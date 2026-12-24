// Run: node --test tests/fork-root-resolution.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const CDN = 'https://cdn.jsdelivr.net/gh/';
const SHA = 'a'.repeat(40);

for (const file of ['injector.js', 'kefinTweaks-plugin.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
        .match(/^( *)async function resolveRootVersion\(root\) \{[\s\S]*?^\1\}/m)[0];
    const resolver = (ok) => vm.runInNewContext(`${source}\nresolveRootVersion;`, {
        console: { warn() {} },
        fetch: async (url) => {
            assert.match(url, /repos\/malte9799\/KefinTweaks\//);
            return { ok, json: async () => ({ tag_name: 'v9.9.9', sha: SHA }) };
        }
    });

    test(`${file}: floating roots of both repositories resolve inside the fork`, async () => {
        for (const owner of ['ranaldsgift', 'malte9799']) {
            assert.equal(await resolver(true)(`${CDN}${owner}/KefinTweaks@latest/`), `${CDN}malte9799/KefinTweaks@v9.9.9/`);
            for (const ref of ['main', 'experimental']) {
                assert.equal(await resolver(true)(`${CDN}${owner}/KefinTweaks@${ref}/`), `${CDN}malte9799/KefinTweaks@${SHA}/`);
            }
            assert.equal(await resolver(false)(`${CDN}${owner}/KefinTweaks@latest/`), `${CDN}malte9799/KefinTweaks@latest/`);
        }
    });

    test(`${file}: pinned and self-hosted roots stay unchanged`, async () => {
        for (const root of [`${CDN}ranaldsgift/KefinTweaks@v0.5.3/`, `${CDN}ranaldsgift/KefinTweaks@${SHA}/`, 'https://example.com/KefinTweaks/']) {
            assert.equal(await resolver(true)(root), root);
        }
    });
}

test('a script URL pasted as custom source is saved as its folder', () => {
    const source = fs.readFileSync(path.join(__dirname, '../kefinTweaks-plugin.js'), 'utf8')
        .match(/^( *)function buildKefinTweaksRootUrl\([\s\S]*?^\1\}/m)[0];
    const build = vm.runInNewContext(`${source}\nbuildKefinTweaksRootUrl;`);
    const root = `${CDN}malte9799/KefinTweaks@latest/`;
    for (const input of [root, root.slice(0, -1), `${root}kefinTweaks-plugin.js`, `${root}kefinTweaks-plugin.js/`, ` ${root}kefinTweaks-plugin.js?v=1 `]) {
        assert.equal(build('custom', input), root);
    }
    assert.equal(build('custom', '/web/KefinTweaks'), '/web/KefinTweaks/');
});
