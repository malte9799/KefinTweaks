// Run: node --test tests/games-pages-root.test.cjs
// Runs the real root lookup script from the game pages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ORIGINAL = 'https://cdn.jsdelivr.net/gh/ranaldsgift/KefinTweaks@latest/';
const FORK = 'https://cdn.jsdelivr.net/gh/example/KefinTweaks@abc';

function rootOf(page, own, parent) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'pages', page), 'utf8');
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    const window = { KefinTweaksConfig: own, location: { href: 'https://host/files/pages/x.html' } };
    if (parent === 'cross-origin') {
        window.parent = { get KefinTweaksConfig() { throw new Error('SecurityError'); } };
    } else {
        window.parent = parent ? { KefinTweaksConfig: parent } : window;
    }
    const links = [];
    vm.runInNewContext(script, { window, document: { createElement: () => ({}), head: { appendChild: (el) => links.push(el.href) } } });
    const root = window.__quizRoot ?? window.__mlutRoot;
    if (page === 'movieLut.html') assert.deepEqual(links, [`${root}pages/movieLut.css`]);
    return root;
}

for (const page of ['3x3.html', 'quiz.html', 'movieLut.html']) {
    test(`${page} loads its script from the resolved root`, () => {
        const config = { kefinTweaksRoot: ORIGINAL, kefinTweaksRootResolved: FORK };
        assert.equal(rootOf(page, config), `${FORK}/`);
        assert.equal(rootOf(page, undefined, config), `${FORK}/`);
        assert.equal(rootOf(page, { kefinTweaksRoot: ORIGINAL }, config), `${FORK}/`);
        assert.equal(rootOf(page, config, 'cross-origin'), `${FORK}/`);
    });

    test(`${page} keeps the old fallbacks`, () => {
        assert.equal(rootOf(page, { kefinTweaksRoot: ORIGINAL }), ORIGINAL);
        assert.equal(rootOf(page, { kefinTweaksRoot: ORIGINAL }, 'cross-origin'), ORIGINAL);
        assert.equal(rootOf(page, undefined, { kefinTweaksRoot: ORIGINAL }), ORIGINAL);
        assert.equal(rootOf(page, undefined), 'https://host/files/');
    });
}
