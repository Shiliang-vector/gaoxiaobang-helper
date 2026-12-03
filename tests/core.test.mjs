// Core-logic tests for gaoxiaobang-helper.user.js
// Extracts selected functions from the real userscript (read-only) and runs them
// in a small Node VM context with stubs. No browser / jsdom required.
import fs from 'node:fs';
import path from 'node:path';

const scriptPath = path.resolve('gaoxiaobang-helper.user.js');
const src = fs.readFileSync(scriptPath, 'utf8');

function extractFunction(source, name) {
    const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
    const m = re.exec(source);
    if (!m) throw new Error('function not found: ' + name);
    const start = m.index;
    const firstBrace = source.indexOf('{', start);
    let depth = 0;
    let quote = null;
    let esc = false;
    let lineComment = false;
    let blockComment = false;
    let prevSignificant = '';
    const regexAllowedAfter = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
    for (let i = firstBrace; i < source.length; i++) {
        const ch = source[i];
        const next = source[i + 1];
        if (lineComment) { if (ch === '\n') lineComment = false; continue; }
        if (blockComment) { if (ch === '*' && next === '/') { blockComment = false; i++; } continue; }
        if (quote) {
            if (esc) { esc = false; continue; }
            if (ch === '\\') { esc = true; continue; }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
        if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
        if (ch === '/' && regexAllowedAfter.has(prevSignificant)) {
            // regex literal: skip to closing / (respecting escapes and [classes])
            let inClass = false;
            let j = i + 1;
            for (; j < source.length; j++) {
                const rc = source[j];
                if (rc === '\\') { j++; continue; }
                if (rc === '[') { inClass = true; continue; }
                if (rc === ']') { inClass = false; continue; }
                if (rc === '/' && !inClass) break;
                if (rc === '\n') break;
            }
            i = j;
            while (/[a-z]/i.test(source[i + 1] || '')) i++;
            prevSignificant = '/';
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') { quote = ch; prevSignificant = ch; continue; }
        if (ch === '{') { depth++; prevSignificant = '{'; continue; }
        if (ch === '}') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
            prevSignificant = '}';
            continue;
        }
        if (!/\s/.test(ch)) prevSignificant = ch;
    }
    throw new Error('unbalanced function: ' + name);
}

function loadFunctions(names, extra) {
    const parts = names.map((n) => extractFunction(src, n));
    const code = parts.join('\n\n') + '\n' + (extra || '');
    // eslint-disable-next-line no-new-func
    return new Function(code + '\nreturn {' + names.join(',') + '};')();
}

let pass = 0;
let fail = 0;
function eq(actual, expected, label) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) { pass++; console.log('  ok   ' + label); }
    else { fail++; console.log('  FAIL ' + label + '\n       expected ' + e + '\n       actual   ' + a); }
}
function ok(value, label) {
    if (value) { pass++; console.log('  ok   ' + label); }
    else { fail++; console.log('  FAIL ' + label); }
}

console.log('1) sliceBalanced');
{
    const { sliceBalanced } = loadFunctions(['sliceBalanced']);
    const text = 'var a = [1, [2, "]", {"x": 3}], "a]b"];';
    const start = text.indexOf('[');
    eq(sliceBalanced(text, start, '[', ']'), '[1, [2, "]", {"x": 3}], "a]b"]', 'nested brackets + strings');
    eq(sliceBalanced('x = []', 4, '[', ']'), '[]', 'empty array');
    eq(sliceBalanced('x = [1, 2', 4, '[', ']'), '', 'unbalanced returns empty');
}

console.log('2) unique / DOM nodes');
{
    const { unique } = loadFunctions(['unique']);
    const d1 = { nodeType: 1, id: 'a' };
    const d2 = { nodeType: 1, id: 'b' };
    eq(unique([d1, d2, d1, 'x', 'x', 3, 3]).length, 4, 'DOM nodes dedupe by identity, primitives by value');
}

console.log('3) answer flags');
{
    const { isCorrectFlag } = loadFunctions(['isCorrectFlag']);
    ok(isCorrectFlag({ correct: '1' }), 'string "1"');
    ok(isCorrectFlag({ correct: 1 }), 'number 1');
    ok(isCorrectFlag({ correct: true }), 'boolean true');
    ok(!isCorrectFlag({ correct: '0' }), '"0" false');
    ok(!isCorrectFlag({ correct: 0 }), '0 false');
    ok(!isCorrectFlag(null), 'null false');
}

console.log('4) video-quiz answer mapping');
{
    const { mapVideoQuizAnswer } = loadFunctions(['mapVideoQuizAnswer']);
    eq(mapVideoQuizAnswer('AC', 4), [0, 2], 'letters AC');
    eq(mapVideoQuizAnswer('对', 2), [0], 'true/false 对');
    eq(mapVideoQuizAnswer('错', 2), [1], 'true/false 错');
    eq(mapVideoQuizAnswer('B', 2), [1], 'single B');
    eq(mapVideoQuizAnswer('Z', 2), [], 'out-of-range ignored');
}

console.log('5) AI letter parsing');
{
    const { parseLetters } = loadFunctions(['parseLetters']);
    eq(parseLetters('AC', 4), [0, 2], 'AC');
    eq(parseLetters('A,C', 4), [0, 2], 'A,C');
    eq(parseLetters('答案：A', 4), [0], '答案：A');
    eq(parseLetters('A', 4), [0], 'A');
    eq(parseLetters('E', 4), [], 'E out of range');
}

console.log('6) chat URL builder');
{
    const { buildChatUrl } = loadFunctions(['buildChatUrl']);
    eq(buildChatUrl('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions', 'bare host');
    eq(buildChatUrl('https://api.deepseek.com/chat/completions'), 'https://api.deepseek.com/chat/completions', 'already full');
    eq(buildChatUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions', 'v1 base');
    eq(buildChatUrl(''), '', 'empty');
}

console.log('7) clean AI text');
{
    const { cleanAIText } = loadFunctions(['cleanAIText']);
    eq(cleanAIText('```text\n你好**世界**\n```'), '你好世界', 'fences + bold');
    eq(cleanAIText('正文：这是正文'), '这是正文', 'prefix 正文');
    eq(cleanAIText('## 标题\n内容'), '标题\n内容', 'markdown heading');
}

console.log('8) extractQuestionListFromHtml (real answer-page shape)');
{
    const documentStub = {
        createElement: () => ({ textContent: '', remove() {} }),
        head: { appendChild() {} },
        documentElement: { appendChild() {} }
    };
    const sandbox = { W: {}, window: {}, document: documentStub, console };
    const { extractQuestionListFromHtml, sliceBalanced } = loadFunctions(['sliceBalanced', 'extractQuestionListFromHtml']);
    // bind sandbox globals by re-evaluating with them in scope
    const fn = new Function('W', 'window', 'document', 'console',
        extractFunction(src, 'sliceBalanced') + '\n' +
        extractFunction(src, 'isCorrectFlag') + '\n' +
        extractFunction(src, 'countCorrectFlags') + '\n' +
        extractFunction(src, 'parseArrayLiteral') + '\n' +
        extractFunction(src, 'extractQuestionListFromHtml') +
        '\nreturn extractQuestionListFromHtml;');
    const extract = fn(sandbox.W, sandbox.window, sandbox.document, sandbox.console);
    const html = '<html><script>var questionList = [{"name":"1+1=?","answerList":[{"answerId":101,"text":"1","correct":"0"},{"answerId":102,"text":"2","correct":"1"}]}];</script></html>';
    const list = extract(html);
    eq(Array.isArray(list) && list.length, 1, 'parses one question');
    eq(list && list[0].answerList[1].answerId, 102, 'keeps answerId');
    eq(extract('<html>no data</html>'), null, 'returns null when missing');
}

console.log('9) applyQuestionList maps answerId -> icon clicks');
{
    function makeIcon(id) {
        return {
            id,
            className: '',
            getAttribute(name) { return name === 'answer_id' ? String(id) : null; },
            click() { this.className = 'gxb-icon-radio checked'; }
        };
    }
    const icons1 = [makeIcon(11), makeIcon(12), makeIcon(13)];
    const icons2 = [makeIcon(21), makeIcon(22)];
    const containers = [
        { icons: icons1 },
        { icons: icons2 }
    ];
    const helper = [
        'function getQuestionContainers(){ return containers; }',
        'function getOptionIcons(container){ return container.icons; }',
        'function findOptionIconById(id, container){',
        '  const c = container || null;',
        '  const pool = c ? c.icons : containers.reduce((a, x) => a.concat(x.icons), []);',
        '  return pool.find(function (i) { return i.getAttribute("answer_id") === String(id); }) || null;',
        '}',
        'function isOptionSelected(icon){ return /checked/.test(icon.className || ""); }',
        'function clickOption(icon){ if (!icon) return false; if (isOptionSelected(icon)) return true; icon.click(); return isOptionSelected(icon); }',
        'function questionKeyOf(){ return ""; }',
        'function normText(s){ return String(s == null ? "" : s).replace(/\\s+/g, ""); }',
        'function logLine(){}'
    ].join('\n');
    const fn = new Function('containers',
        extractFunction(src, 'isCorrectFlag') + '\n' +
        extractFunction(src, 'applyQuestionList') + '\n' +
        helper +
        '\nreturn applyQuestionList;');
    const apply = fn(containers);
    const list = [
        { answerList: [{ answerId: 11, correct: '0' }, { answerId: 12, correct: '1' }] },
        { answerList: [{ answerId: 21, correct: '0' }, { answerId: 22, correct: '0' }] }
    ];
    const r = apply(list);
    eq(r.plan.length, 1, 'one question has a correct answer');
    eq(r.plan[0].qIndex, 1, 'question index 1');
    eq(r.missing, [2], 'question 2 has no correct flag -> missing');
    ok(/checked/.test(icons1[1].className), 'correct option got clicked');
    ok(!/checked/.test(icons1[0].className), 'wrong option untouched');
}

console.log('10) stop/reset race protection (saveState/runAlive)');
{
    const body = [
        'const store = arguments[0];',
        'function safeGet(k, d) { return store[k] === undefined ? d : store[k]; }',
        'function safeSet(k, v) { store[k] = v; }',
        'function stateKey(id) { return "state:" + id; }',
        extractFunction(src, 'loadState'),
        extractFunction(src, 'saveState'),
        extractFunction(src, 'runAlive'),
        extractFunction(src, 'newState'),
        'return { saveState, runAlive, newState, loadState };'
    ].join('\n');
    const fn = new Function(body);
    const store = {};
    const api = fn(store);

    const st1 = api.newState('c1', 'all');
    api.saveState(st1, true);
    ok(api.runAlive(st1), 'new run is alive');

    // stop overwrites with inactive snapshot
    const stopped = Object.assign({}, st1, { active: false, phase: 'stopped' });
    api.saveState(stopped);
    ok(!api.runAlive(st1), 'stopped run is not alive');

    // stale handler tries to write active:true again -> must be blocked
    api.saveState(st1);
    eq(api.loadState('c1').active, false, 'stale active write blocked after stop');

    // a new run with a new runId can start from the inactive state
    const st2 = api.newState('c1', 'all');
    api.saveState(st2, true);
    ok(api.runAlive(st2), 'new run is alive after force start');
    api.saveState(st1); // old run must not clobber
    eq(api.loadState('c1').runId, st2.runId, 'old run cannot overwrite new runId');

    // reset tombstone blocks an old run too
    api.saveState({ classId: 'c1', active: false, phase: 'reset', runId: 'reset-1', startedAt: 0 }, true);
    ok(!api.runAlive(st2), 'run is dead after reset tombstone');
    api.saveState(st2);
    eq(api.loadState('c1').phase, 'reset', 'stale write blocked after reset');
}

console.log('11) quiz done detection (list text contains 已提交0次)');
{
    const { quizIsDoneByText } = loadFunctions(['quizIsDoneByText']);
    ok(!quizIsDoneByText('未开始 已开始 已截止 提交截止时间：2027-12-31 有效提交次数1,已提交0次 暂无成绩'), '0 submissions => not done');
    ok(!quizIsDoneByText('已提交 0 次'), 'spaced 0 => not done');
    ok(quizIsDoneByText('已提交1次'), '1 submission => done');
    ok(quizIsDoneByText('已提交 2 次'), '2 submissions => done');
    ok(quizIsDoneByText('有效得分：95'), 'score => done');
    ok(quizIsDoneByText('已交卷'), 'submitted => done');
}

console.log('12) quiz id from quiz-join chapter_id attribute');
{
    const inner = {
        getAttribute(name) {
            if (name === 'chapter_id') return '123456';
            return null;
        }
    };
    const fakeEl = {
        getAttribute() { return null; },
        querySelectorAll() { return [inner]; }
    };
    const fn = new Function('el',
        extractFunction(src, 'attrQuizId').replace(/\$\$/g, 'fakeQueryAll') + '\n' +
        'function fakeQueryAll(){ return [inner]; }\n' +
        'return attrQuizId(el);');
    // Define inner in the function scope via a wrapper instead
    const fn2 = new Function('el', 'inner',
        extractFunction(src, 'attrQuizId').replace(/\$\$/g, 'fakeQueryAll') + '\n' +
        'function fakeQueryAll(){ return [inner]; }\n' +
        'return attrQuizId(el);');
    eq(fn2(fakeEl, inner), '123456', 'chapter_id attribute is accepted');
}

console.log('\n==== ' + pass + ' passed, ' + fail + ' failed ====');
process.exit(fail ? 1 : 0);
