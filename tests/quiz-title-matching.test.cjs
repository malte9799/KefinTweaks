// Run: node --test tests/quiz-title-matching.test.cjs
// Runs the real pages/quiz.js with DOM-shaped elements and types guesses one key at a time.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'pages/quiz.js'), 'utf8');

class El {
    constructor(tag = 'div') {
        this.tag = tag; this.children = []; this.dataset = {}; this.style = {}; this.listeners = {}; this.value = ''; this.names = new Set();
        const names = this.names;
        this.classList = { add: (n) => names.add(n), remove: (n) => names.delete(n), contains: (n) => names.has(n) };
    }
    set className(value) { this.names.clear(); value.split(' ').forEach((n) => this.names.add(n)); }
    set innerHTML(_) { this.children = []; }
    get parentElement() { return this.parent || null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    appendChild(child) { child.parent = this; this.children.push(child); return child; }
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
    closest() { return this.parent; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; }
    focus() {}
    querySelectorAll(selector) {
        if (selector !== 'img') return [];
        return this.children.flatMap((c) => (c.tag === 'img' ? [c] : c.querySelectorAll('img')));
    }
}

// Filler titles share no beginning with any guess below
const FILLERS = ['Qa', 'Qb', 'Qc', 'Qd', 'Qe', 'Qf', 'Qg', 'Qh', 'Qi', 'Qj', 'Qk', 'Ql', 'Qm', 'Qn', 'Qo', 'Qp', 'Qq'].map((s) => ({ Name: `${s} Zzyzx Filler Movie` }));

async function board(...movies) {
    const wanted = movies.map((movie) => (typeof movie === 'string' ? { Name: movie } : movie));
    const Items = [...wanted, ...FILLERS]
        .map((item, i) => ({ Id: String(i), ImageTags: { Banner: 'x' }, BackdropImageTags: ['x'], ...item }));
    const byId = {};
    const get = (id) => (byId[id] ||= new El());
    let query;
    const body = new El();
    const context = vm.createContext({
        console: { log() {}, warn() {}, error() {} },
        window: {}, FormData: class { append() {} }, setTimeout() {}, setInterval() {}, clearInterval() {},
        fetch: () => new Promise(() => {}),
        // Always take the first remaining movie, so the board has a known order
        Math: Object.assign(Object.create(Math), { random: () => 0, floor: Math.floor, round: Math.round, min: Math.min, max: Math.max, abs: Math.abs }),
        Image: class { set src(_) { this.onload(); } },
        document: {
            readyState: 'complete', body, getElementById: get, createElement: (tag) => new El(tag.toLowerCase()),
            querySelectorAll: (selector) => (selector === '#quizContainer img' ? get('quizContainer').querySelectorAll('img') : [])
        },
        ApiClient: {
            serverId: () => 's', getCurrentUserId: () => 'u', getImageUrl: (id) => `/${id}`,
            getCurrentUser: async () => ({ Name: 'n' }),
            getItems: async (_, options) => { query = options; return { Items }; }
        }
    });
    vm.runInContext(source, context, { timeout: 5000 });
    await new Promise((resolve) => setImmediate(resolve));
    get('quizStartButton').listeners.click[0]();
    const images = () => get('quizContainer').querySelectorAll('img');
    assert.equal(images().length, 9);

    const input = get('quizGuess');
    const solved = () => images().filter((img) => img.classList.contains('fade-out')).map((img) => img.dataset.movieName);
    return {
        fields: () => query.Fields,
        // Returns { title, at } for the first solved movie, or null
        type(text) {
            // Every solved movie adds one points animation
            const before = body.children.length;
            const solvedBefore = solved();
            const steps = text === '' ? [''] : [...text].map((_, i) => [...text].slice(0, i + 1).join(''));
            for (const step of steps) {
                input.value = step;
                input.listeners.input[0].call(input, {});
                if (body.children.length > before) {
                    assert.equal(input.value, '', 'field is cleared');
                    return { title: solved().find((title) => !solvedBefore.includes(title)), at: step };
                }
            }
            return null;
        }
    };
}

const solves = async (movies, guess, title, at = guess) =>
    assert.deepEqual((await board(...[].concat(movies))).type(guess), { title, at }, `${guess} -> ${title}`);
const ignores = async (movies, guess) =>
    assert.equal((await board(...[].concat(movies))).type(guess), null, `${guess} must not match ${JSON.stringify(movies)}`);

const STAR_WARS = 'Star Wars: Episode IV - A New Hope';
const BORAT = 'Borat: VHS Kassette vom Material gefunden „sub-akzeptabel“ von Kasachisches Ministerium';

test('guesses from the issue are accepted', async () => {
    await solves(STAR_WARS, 'Star Wars', STAR_WARS);
    await solves(STAR_WARS, 'a new hope', STAR_WARS);
    await solves(BORAT, 'borat', BORAT);
    await solves('Matrix', 'Matrx', 'Matrix');
    await solves('Interstellar', 'Interstelar', 'Interstellar');
    await solves('Interstellar', 'Intersetllar', 'Interstellar');
    // Already solved one key earlier, as a missing "a"
    await solves('Interstellar', 'Interstellra', 'Interstellar', 'Interstellr');
    await solves('Goodfellas', 'Goodfellsa', 'Goodfellas', 'Goodfells');
    await solves('The Matrix', 'Matrix', 'The Matrix');
    await solves('Matrix', 'The Matrix', 'Matrix');
    await solves('Das Boot', 'boot', 'Das Boot');
});

test('titles without Latin letters need the real title, and empty input never matches', async () => {
    const japanese = '千と千尋の神隠し';
    for (const title of ['1917', japanese, '300']) {
        for (const guess of ['', ' ', '3', '!?', 'x', '...']) await ignores(title, guess);
        await solves(title, title, title);
    }
    await ignores('1917', '1918');
    await ignores('がき大将', 'かき大将');
    await solves({ Name: japanese, OriginalTitle: 'Spirited Away' }, 'spirited away', japanese);
});

test('the original title is requested and accepted, a missing one is not guessable', async () => {
    const b = await board({ Name: 'Stirb langsam', OriginalTitle: 'Die Hard' }, 'Heat');
    assert.match(b.fields(), /\bOriginalTitle\b/);
    assert.deepEqual(b.type('die hard'), { title: 'Stirb langsam', at: 'die hard' });
    await solves({ Name: 'Stirb langsam', OriginalTitle: 'Die Hard' }, 'stirb langsam', 'Stirb langsam');
    await ignores('Heat', 'undefined');
    await ignores({ Name: 'Heat', OriginalTitle: null }, 'null');
});

test('case, accents, umlauts, punctuation and "&" do not matter', async () => {
    await solves('Amélie', 'amelie', 'Amélie');
    await solves('Der Übergang', 'ubergang', 'Der Übergang');
    await solves('Der Übergang', 'der uebergang', 'Der Übergang');
    await solves('Der Übergang', 'Übergang', 'Der Übergang');
    await solves('Der große Diktator', 'der grosse diktator', 'Der große Diktator');
    await solves('Fast & Furious', 'fast and furious', 'Fast & Furious');
    await solves('Susi und Strolch', 'susi & strolch', 'Susi und Strolch');
    await solves('Spider-Man', 'spiderman', 'Spider-Man');
    await solves('WALL·E', 'wall-e', 'WALL·E');
    await solves('A.I.', 'ai', 'A.I.');
    await solves("Ocean's Eleven", 'oceans eleven', "Ocean's Eleven");
});

test('short titles need an exact match', async () => {
    for (const [title, guesses] of Object.entries({
        Up: ['u', 'ip', 'us'], It: ['i', 'at', 'is'], Her: ['he', 'hey', 'hex'], Saw: ['sa', 'law', 'sew'], Heat: ['hea', 'head']
    })) {
        for (const guess of guesses) await ignores(title, guess);
        await solves(title, title.toLowerCase(), title);
    }
    await ignores('A.I.', 'interstellar');
    await ignores('The One', 'one flew over');
    await ignores('Die Hard', 'hard candy');
});

test('a half-typed title does not solve early', async () => {
    for (const title of ['Interstellar', 'Matrix', 'The Silence of the Lambs', 'Blade Runner 2049', '3:10 to Yuma', 'Schindlers Liste']) {
        await ignores(title, title.slice(0, -1));
        await solves(title, title, title);
    }
    await ignores('Interstellar', 'Interstela');
    await ignores('Blade Runner 2049', 'blade runner');
});

test('sequels are not confused', async () => {
    await ignores('Aliens', 'alien');
    await ignores('Toy Story 3', 'toy story 2');
    await ignores('Toy Story 2', 'toy story');
    await ignores('Rocky II', 'rocky');
    await ignores('Aliens', 'alien covenant');
    await ignores('Titane', 'titanic');
    await ignores('Rocky V', 'rocky iv');
    await ignores('Rocky III', 'rocky ii');
    await ignores('Gladiator II', 'gladiator');
    await ignores("Ocean's Twelve", "ocean's eleven");
    await solves(['Toy Story 2', 'Toy Story 3'], 'toy story 3', 'Toy Story 3');
    await solves(['Aliens', 'Alien'], 'alien', 'Alien');
    await solves(['Rocky II', 'Rocky'], 'rocky', 'Rocky');
    await solves('Rocky II', 'rocky 2', 'Rocky II');
    await solves('Der Pate 2', 'der pate ii', 'Der Pate 2');
    await solves('Es Kapitel 2', 'es kapitel zwei', 'Es Kapitel 2');
});

test('generic title parts do not identify a movie', async () => {
    await ignores('Dune: Part Two', 'part two');
    await ignores(STAR_WARS, 'episode iv');
    await ignores('Kill Bill: Vol. 2', 'vol. 2');
    await ignores('Pokémon - Der Film', 'der film');
    await solves('Dune: Part Two', 'dune', 'Dune: Part Two');
});

test('the best match wins over earlier, weaker ones', async () => {
    await solves(['Alien: Covenant', 'Alien'], 'alien', 'Alien');
    await solves(['The Mask', 'Mask'], 'mask', 'Mask');
    // "rock" could still become "Rocky", so the title without its article has to wait
    await solves(['The Rock', 'Rocky'], 'rocky', 'Rocky');
    await solves(['The Rock', 'Rocky'], 'the rock', 'The Rock');
});

test('a solved movie that is still fading out is not solved twice', async () => {
    const b = await board('Heat', 'Alien');
    assert.equal(b.type('heat').title, 'Heat');
    assert.equal(b.type('heat'), null);
});
