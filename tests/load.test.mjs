// Load smoke test: evaluates the real userscript in a stubbed browser context
// (document-start, no DOMContentLoaded) and asserts it doesn't throw.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const scriptPath = path.resolve('gaoxiaobang-helper.user.js');
const src = fs.readFileSync(scriptPath, 'utf8');

const listeners = {};
const noop = () => {};
function fakeEl() {
    return {
        style: {}, textContent: '', className: '', innerHTML: '',
        appendChild: noop, remove: noop, setAttribute: noop, addEventListener: noop,
        querySelector: () => null, querySelectorAll: () => [], closest: () => null,
        attachShadow: () => ({ appendChild: noop, querySelector: () => null, querySelectorAll: () => [] })
    };
}
const document = {
    readyState: 'loading',
    addEventListener: (name, fn) => { listeners[name] = fn; },
    createElement: () => fakeEl(),
    head: { appendChild: noop },
    documentElement: { appendChild: noop },
    body: null,
    querySelector: () => null,
    querySelectorAll: () => []
};
const location = {
    host: 'school.class.gaoxiaobang.com',
    hostname: 'school.class.gaoxiaobang.com',
    pathname: '/class/123/unit',
    hash: '',
    search: '',
    origin: 'https://school.class.gaoxiaobang.com',
    protocol: 'https:',
    href: 'https://school.class.gaoxiaobang.com/class/123/unit'
};
function FakeXHR() {}
FakeXHR.prototype = { open: noop, send: noop, addEventListener: noop };
const W = {
    location, document,
    XMLHttpRequest: FakeXHR,
    fetch: () => Promise.resolve({ clone: () => ({ text: () => Promise.resolve('') }) }),
    addEventListener: noop,
    console,
    setTimeout, setInterval, clearTimeout, clearInterval,
    MutationObserver: function () { this.observe = noop; this.disconnect = noop; }
};

const sandbox = {
    window: W, self: W, document, location, navigator: { userAgent: 'node' },
    unsafeWindow: W,
    GM_getValue: () => '',
    GM_setValue: () => {},
    GM_deleteValue: () => {},
    GM_xmlhttpRequest: () => {},
    GM_registerMenuCommand: () => {},
    console,
    setTimeout, setInterval, clearTimeout, clearInterval,
    MutationObserver: W.MutationObserver,
    XMLHttpRequest: FakeXHR,
    fetch: W.fetch,
    URLSearchParams, AbortController, Event: function () {}, MouseEvent: function () {},
    Date, Math, JSON, Number, String, Array, Object, Set, Map, RegExp, Error,
    isFinite, parseFloat, parseInt
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

let failed = false;
try {
    vm.runInContext(src, sandbox, { filename: scriptPath, timeout: 5000 });
    console.log('  ok   userscript evaluated at document-start without throwing');
} catch (e) {
    failed = true;
    console.error('  FAIL load smoke test:', e && e.stack || e);
}
if (typeof listeners.DOMContentLoaded === 'function') {
    // simulate a course page reaching DOMContentLoaded (UI creation path)
    document.body = fakeEl();
    try {
        listeners.DOMContentLoaded();
        console.log('  ok   DOMContentLoaded/boot path executed without throwing');
    } catch (e) {
        failed = true;
        console.error('  FAIL boot path:', e && e.stack || e);
    }
}
process.exit(failed ? 1 : 0);
