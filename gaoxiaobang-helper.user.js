// ==UserScript==
// @name         高校邦全能助手 · 视频+课件+测验+讨论AI
// @namespace    https://github.com/Shiliang-vector/gaoxiaobang-helper
// @version      1.1.0
// @description  一键完成高校邦视频/页面/课件/PPT进度；自动获取测验答案并逐套作答（可选自动/手动提交）；讨论题接入通用大模型 API。仅供学习交流。
// @author       Shiliang-vector
// @icon         https://i.imgs.ovh/2026/12/03/266e66b5742a1953f28118ad1ab24e47.png
// @license      MIT
// @homepageURL  https://github.com/Shiliang-vector/gaoxiaobang-helper
// @supportURL   https://github.com/Shiliang-vector/gaoxiaobang-helper/issues
// @downloadURL  https://raw.githubusercontent.com/Shiliang-vector/gaoxiaobang-helper/main/gaoxiaobang-helper.user.js
// @updateURL    https://raw.githubusercontent.com/Shiliang-vector/gaoxiaobang-helper/main/gaoxiaobang-helper.user.js
// @match        *://*.gaoxiaobang.com/*
// @match        *://gaoxiaobang.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      *
// @run-at       document-start
// @noframes
// ==/UserScript==

/*
 * ============================================================================
 * 高校邦全能助手
 * ----------------------------------------------------------------------------
 * 功能：
 *   1. 一键完成当前课程所有 Video 章节进度（直接调用平台自身进度上报接口），
 *      并顺带 GET 一遍 Page/UEditor/Html 页面章节、上报 PPT 课件。
 *   2. Courseware 课件逐页打开，让平台自身 JS 上报学习记录。
 *   3. 自动进入测验列表 → 逐套打开测验 → 从官方答案页（/submission/1）
 *      读取 questionList 中的 correct 标记 → 自动点选正确答案 →
 *      可选自动交卷（点提交 + 确认弹窗）或手动提交（填好后由用户点提交，
 *      脚本检测到提交成功后自动切到下一套）。
 *   4. 讨论题：读取讨论题目 → 调用通用大模型 API（OpenAI 兼容格式）生成
 *      中文回复 → 写入 UEditor 编辑器 → 可选自动发布或手动发布。
 *   5. 视频内随堂弹题自动作答（.correctAnswer 里现成的答案）。
 *
 * 设计原则：
 *   - 测验答案只用「官方答案页」里的 correct 标记，不用 AI 猜；
 *   - 找不到答案 / 有题没填上时默认不自动交卷，避免白白浪费次数；
 *   - 所有状态存 GM 存储，跨页面/刷新可续跑；
 *   - 页面结构变化时尽量用多套备选选择器，并在面板日志里说明卡在哪一步。
 * ============================================================================
 */

(function () {
    'use strict';

    /* ========================================================================
     * 0. 基础常量与工具
     * ===================================================================== */
    const VERSION = '1.1.0';
    const TAG = '[高校邦助手]';
    const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

    const K_CFG = 'gxb_allinone_cfg_v1';
    const K_STATE = 'gxb_allinone_state_v1_';

    const DEFAULT_CFG = {
        // 功能开关
        autoVideo: true,           // 自动刷视频进度
        autoPage: true,            // 自动完成图文页面
        autoQuiz: true,            // 自动处理测验
        autoTopic: true,           // 自动处理讨论
        videoQuiz: true,           // 视频内随堂弹题自动作答
        skipEmptyPhases: true,     // 没有测验/讨论等空阶段时自动跳过
        // 提交策略
        autoSubmitQuiz: true,      // 测验填完后自动交卷
        autoSubmitTopic: true,     // 讨论填完后自动发布
        submitWithBlanks: false,   // 有填空题未填时仍然自动交卷（默认不交，避免丢分）
        aiQuizFallback: false,     // 答案页取不到答案时用 AI 兜底（默认关闭）
        // AI 配置（OpenAI 兼容）
        apiUrl: 'https://api.deepseek.com/chat/completions',
        apiKey: '',
        model: 'deepseek-chat',
        temperature: 0.7,
        topicWords: 450,
        topicExtraPrompt: '',
        // 界面
        panelMin: false
    };

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function safeGet(key, def) {
        try {
            const v = GM_getValue(key, undefined);
            return v === undefined ? def : v;
        } catch (e) { return def; }
    }
    function safeSet(key, val) {
        try { GM_setValue(key, val); } catch (e) { }
    }
    function safeDel(key) {
        try { GM_deleteValue(key); } catch (e) { }
    }

    function loadCfg() {
        let saved = {};
        try { saved = JSON.parse(safeGet(K_CFG, '{}') || '{}') || {}; } catch (e) { saved = {}; }
        const cfg = Object.assign({}, DEFAULT_CFG, saved);
        // 兼容用户以前装过的「小测AI助手 / 高校邦网课助手」的配置
        try {
            if (!cfg.apiKey) cfg.apiKey = safeGet('deepseek_api_key', '') || '';
            if (!cfg.apiUrl || cfg.apiUrl === DEFAULT_CFG.apiUrl) {
                const oldUrl = safeGet('deepseek_api_url', '');
                if (oldUrl) cfg.apiUrl = oldUrl;
            }
            if (!cfg.model || cfg.model === DEFAULT_CFG.model) {
                const oldModel = safeGet('deepseek_model', '');
                if (oldModel) cfg.model = oldModel;
            }
        } catch (e) { }
        return cfg;
    }
    function saveCfg(cfg) { safeSet(K_CFG, JSON.stringify(cfg)); }

    const cfg = loadCfg();

    function $(sel, root) {
        try { return (root || document).querySelector(sel); } catch (e) { return null; }
    }
    function $$(sel, root) {
        try { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); } catch (e) { return []; }
    }
    function textOf(el) {
        return el ? String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '';
    }
    function visible(el) {
        if (!el || !el.isConnected) return false;
        try {
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
            return el.getClientRects().length > 0;
        } catch (e) { return false; }
    }
    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function normText(str) {
        return String(str == null ? '' : str).replace(/\s+/g, '')
            .replace(/[，。！？、；：,.!?;:（）()【】\[\]「」《》]/g, '').trim();
    }
    function unique(arr) {
        const out = [];
        const seenKeys = new Set();
        const seenNodes = new Set();
        arr.forEach(function (x) {
            if (x && typeof x === 'object' && x.nodeType) {
                if (seenNodes.has(x)) return;
                seenNodes.add(x);
                out.push(x);
                return;
            }
            const k = typeof x === 'object' ? JSON.stringify(x) : String(x);
            if (seenKeys.has(k)) return;
            seenKeys.add(k);
            out.push(x);
        });
        return out;
    }
    async function waitFor(fn, timeout, interval) {
        const t0 = Date.now();
        const gap = interval || 300;
        while (Date.now() - t0 < (timeout || 10000)) {
            let v = null;
            try { v = fn(); } catch (e) { v = null; }
            if (v) return v;
            await sleep(gap);
        }
        return null;
    }
    function cssEscape(value) {
        if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(String(value));
        return String(value).replace(/["\\]/g, '\\$&');
    }
    function detectClassId() {
        const m = location.pathname.match(/\/class\/(\d+)/);
        if (m) return m[1];
        try {
            const info = W.classinfo || W.classInfo || window.classinfo;
            if (info && info.classId) return String(info.classId);
        } catch (e) { }
        return '';
    }
    function detectQuizId() {
        const m = location.pathname.match(/\/quiz\/(\d+)/);
        if (m) return m[1];
        try {
            const info = W.quizInfo;
            if (info && (info.quizId || info.quiz_id)) return String(info.quizId || info.quiz_id);
        } catch (e) { }
        return '';
    }
    function detectChapterId() {
        const m = location.pathname.match(/\/chapter\/(\d+)/);
        if (m) return m[1];
        try {
            const hash = location.hash || '';
            const h = hash.match(/chapterId=(\d+)/);
            if (h) return h[1];
        } catch (e) { }
        return '';
    }
    function originOf() { return location.origin || (location.protocol + '//' + location.host); }
    // 只在课程页/学习页运行；学校首页、CAS 登录页、门户页不显示面板
    function isClassHost() {
        return /\.class\.gaoxiaobang\.com$/i.test(location.host) || /^class\.gaoxiaobang\.com$/i.test(location.host);
    }
    function isLearningContext() {
        const classHost = isClassHost();
        const clsPath = /\/class\/\d+/.test(location.pathname) || /\/class\/\d+/.test(location.hash || '');
        if (clsPath) return true;
        if (!classHost) return false;
        try {
            return !!(W.classinfo && W.classinfo.classId);
        } catch (e) { return false; }
    }

    /* ========================================================================
     * 1. 页面类型判断
     * ===================================================================== */
    function pageKind() {
        const path = location.pathname.replace(/\/+$/, '');
        if (/\/quiz\/\d+\/submission\//.test(path)) return 'quizResult';
        if (/\/quiz\/\d+/.test(path)) return 'quiz';
        if (/\/exam\/\d+/.test(path)) return 'exam';
        if (/\/assignment\/\d+/.test(path)) return 'assignment';
        if (/\/unit\/\d+\/chapter\/\d+/.test(path)) return 'chapter';
        if (/\/unit$/.test(path) || /\/unit\/$/.test(location.pathname)) return 'unit';
        if (/\/quiz$/.test(path)) return 'quizList';
        if (/\/assignment$/.test(path)) return 'assignmentList';
        if (/\/exam$/.test(path)) return 'examList';
        // 兜底：有些页面把路由放在 hash 里
        const hash = location.hash || '';
        if (/\/quiz\/\d+\/submission\//.test(hash)) return 'quizResult';
        if (/\/quiz\/\d+/.test(hash)) return 'quiz';
        if (/\/quiz(\/|\?|$)/.test(hash)) return 'quizList';
        if (/\/unit\/\d+\/chapter\/\d+/.test(hash) || /chapterId=\d+/.test(hash)) return 'chapter';
        if (/\/unit(\/|\?|$)/.test(hash)) return 'unit';
        if (/\/topics?(\/|\?|$)/.test(hash)) return 'chapter';
        return 'other';
    }
    function isTopicPage() {
        // 注意：左侧目录里也会有 a[content_type="Topic"]，不能拿它判断当前页。
        // 只认可见的讨论正文/回复区 DOM，避免把视频页里的隐藏模板当成讨论页。
        const containers = ['.topic-content', '.topic-subject-container', '.topic-reply-container',
            '.topic-subject', '.topic-detail'];
        for (let i = 0; i < containers.length; i++) {
            if (visible($(containers[i]))) return true;
        }
        const ue = $('iframe[id^="ueditor_"]');
        const submit = $('i.post-submit, .post-submit');
        if (ue && visible(ue) && submit && visible(submit)) return true;
        return false;
    }
    function quizPaperRoot() {
        return $('#quizPaper') || $('.quiz-paper') || $('.quiz-content') || null;
    }
    function getQuestionItems() {
        const root = quizPaperRoot() || document;
        let items = $$('.question-item', root);
        if (!items.length) items = $$('.question-item');
        if (!items.length) items = $$('.examination-item');
        return unique(items);
    }
    function hasQuizPaper() {
        return !!(quizPaperRoot() || getQuestionItems().length ||
            $('#quizSubmit') || $('.quiz-option .gxb-btn-pri'));
    }

    /* ========================================================================
     * 2. 网络抓包（用于在测验列表页自动发现测验数据）
     * ===================================================================== */
    const netRecords = [];
    function recordNet(url, body) {
        try {
            if (!url || typeof body !== 'string' || !body) return;
            const trimmed = body.trim();
            if (trimmed[0] !== '{' && trimmed[0] !== '[') return;
            netRecords.push({ url: String(url), body: body.slice(0, 800000), at: Date.now() });
            if (netRecords.length > 60) netRecords.shift();
        } catch (e) { }
    }
    function installNetworkCapture() {
        try {
            const XHR = W.XMLHttpRequest;
            if (XHR && XHR.prototype && !XHR.prototype.__gxbHooked) {
                const origOpen = XHR.prototype.open;
                const origSend = XHR.prototype.send;
                XHR.prototype.open = function (method, url) {
                    try { this.__gxbUrl = url; } catch (e) { }
                    return origOpen.apply(this, arguments);
                };
                XHR.prototype.send = function () {
                    try {
                        const xhr = this;
                        xhr.addEventListener('load', function () {
                            try {
                                if (!xhr.__gxbUrl) return;
                                if (!/quiz|paper|exam|assignment|chapter|unit|test|homework|question/i.test(String(xhr.__gxbUrl))) return;
                                if (xhr.responseType && xhr.responseType !== 'text' && xhr.responseType !== 'json') return;
                                const body = xhr.responseType === 'json' ? JSON.stringify(xhr.response) : xhr.responseText;
                                recordNet(xhr.__gxbUrl, body);
                            } catch (e) { }
                        });
                    } catch (e) { }
                    return origSend.apply(this, arguments);
                };
                XHR.prototype.__gxbHooked = true;
            }
        } catch (e) { }

        try {
            if (W.fetch && !W.fetch.__gxbHooked) {
                const origFetch = W.fetch;
                const wrapped = function (input, init) {
                    const url = typeof input === 'string' ? input : (input && input.url) || '';
                    return origFetch.apply(W, arguments).then(function (resp) {
                        try {
                            if (/quiz|paper|exam|assignment|chapter|unit|test|homework|question/i.test(url)) {
                                resp.clone().text().then(function (txt) { recordNet(url, txt); }).catch(function () { });
                            }
                        } catch (e) { }
                        return resp;
                    });
                };
                wrapped.__gxbHooked = true;
                W.fetch = wrapped;
            }
        } catch (e) { }
    }
    if (isClassHost()) installNetworkCapture();

    /* ========================================================================
     * 3. 课程章节数据读取（unitList / 页面 DOM 双通道）
     * ===================================================================== */
    function looksLikeChapterTree(node, depth) {
        if (!node || typeof node !== 'object' || depth > 6) return false;
        if (Array.isArray(node)) {
            const n = Math.min(node.length, 80);
            for (let i = 0; i < n; i++) if (looksLikeChapterTree(node[i], depth + 1)) return true;
            return false;
        }
        if (node.chapterId && (node.contentType || node.content_type)) return true;
        const keys = ['unitList', 'itemList', 'chapterList', 'items', 'chapters'];
        for (let k = 0; k < keys.length; k++) {
            if (node[keys[k]] && looksLikeChapterTree(node[keys[k]], depth + 1)) return true;
        }
        return false;
    }

    function getUnitList() {
        const candidates = ['unitList', 'chapterList', 'courseData', 'chapters', 'unitData', 'data'];
        for (let i = 0; i < candidates.length; i++) {
            try {
                const v = W[candidates[i]] || window[candidates[i]];
                if (Array.isArray(v) && v.length && looksLikeChapterTree(v, 0)) return v;
            } catch (e) { }
        }
        return null;
    }

    function collectChapterRecords() {
        const out = [];
        const seen = new Set();

        function add(rec) {
            if (!rec || !rec.chapterId) return;
            const key = String(rec.chapterId);
            if (seen.has(key)) return;
            seen.add(key);
            rec.chapterId = key;
            rec.contentType = String(rec.contentType || '');
            rec.title = String(rec.title || '');
            rec.unitId = rec.unitId ? String(rec.unitId) : '';
            rec.quizId = rec.quizId ? String(rec.quizId) : '';
            out.push(rec);
        }

        const data = getUnitList();
        if (data) {
            const walk = function (node, ctxUnitId) {
                if (Array.isArray(node)) {
                    node.forEach(function (n) { walk(n, ctxUnitId); });
                    return;
                }
                if (!node || typeof node !== 'object') return;
                const ownUnitId = node.unitId || node.unit_id ||
                    ((node.itemList || node.unitList) ? (node.id || node.unit_id || node.unitId) : '') || '';
                const unitId = ownUnitId ? String(ownUnitId) : ctxUnitId;
                if (node.chapterId && (node.contentType || node.content_type)) {
                    add({
                        chapterId: node.chapterId,
                        contentType: node.contentType || node.content_type,
                        title: node.chapterName || node.chapterTitle || node.title || node.name || '',
                        unitId: unitId,
                        quizId: node.quizId || node.quiz_id || node.paperId || node.paper_id ||
                            node.examId || node.exam_id || node.assignmentId || node.assignment_id || ''
                    });
                }
                ['unitList', 'itemList', 'chapterList', 'items', 'chapters', 'list', 'children'].forEach(function (k) {
                    if (node[k]) walk(node[k], unitId);
                });
            };
            walk(data, '');
        }

        // DOM 兜底：课程目录页/章节页左侧目录
        try {
            $$('a.chapter-info, a[content_type], a[content-type]').forEach(function (a) {
                let chapterId = a.getAttribute('chapter_id') || a.getAttribute('chapterId') ||
                    a.getAttribute('data-chapter-id') || a.dataset.chapterId || '';
                const type = a.getAttribute('content_type') || a.getAttribute('contentType') ||
                    a.getAttribute('data-content-type') || '';
                const href = a.getAttribute('href') || '';
                if (!chapterId) {
                    const m = href.match(/\/chapter\/(\d+)/);
                    if (m) chapterId = m[1];
                }
                if (!chapterId) return;
                let unitId = '';
                const unitEl = a.closest('[data-unit-id], .unit-list[data-unit-id], .unit-item');
                if (unitEl) unitId = unitEl.getAttribute('data-unit-id') || unitEl.dataset.unitId || '';
                if (!unitId) {
                    const m2 = href.match(/\/unit\/(\d+)\/chapter\//);
                    if (m2) unitId = m2[1];
                }
                add({
                    chapterId: chapterId,
                    contentType: type,
                    title: a.getAttribute('title') || a.getAttribute('data-title') || textOf(a),
                    unitId: unitId,
                    quizId: a.getAttribute('quiz_id') || a.getAttribute('data-quiz-id') ||
                        a.getAttribute('exam_id') || a.getAttribute('data-exam-id') || ''
                });
            });
        } catch (e) { }

        if (!out.length) return [];
        return out;
    }

    function isVideo(rec) { return /^video$/i.test(rec.contentType); }
    function isPage(rec) { return /^(page|ueditor|html|document|text|article)$/i.test(rec.contentType); }
    function isCourseware(rec) {
        if (/^courseware$/i.test(rec.contentType)) return true;
        return !rec.contentType && /课件/.test(rec.title);
    }
    function isPpt(rec) { return /^(ppt|pptx)$/i.test(rec.contentType); }
    function isTopic(rec) {
        if (/^(topic|discuss|discussion)$/i.test(rec.contentType)) return true;
        // 只有类型缺失时才按标题猜，避免把标题里带“讨论”的视频/测验误判
        return !rec.contentType && /讨论/.test(rec.title);
    }
    function isQuizLike(rec) {
        if (/^(quiz|exam|assignment|homework|test|exercise)$/i.test(rec.contentType)) return true;
        return !rec.contentType && /测验|考试|作业|测试/.test(rec.title);
    }
    function chapterUrl(rec) {
        if (!rec.unitId || !rec.chapterId) return '';
        return originOf() + '/class/' + detectClassId() + '/unit/' + rec.unitId + '/chapter/' + rec.chapterId;
    }

    /* ========================================================================
     * 4. 状态管理（按 classId 存 GM 存储，支持跨页面续跑）
     * ===================================================================== */
    function stateKey(classId) { return K_STATE + (classId || 'default'); }
    function loadState(classId) {
        try {
            const raw = safeGet(stateKey(classId), '');
            if (!raw) return null;
            const st = JSON.parse(raw);
            if (!st || typeof st !== 'object') return null;
            st.quizQueue = Array.isArray(st.quizQueue) ? st.quizQueue : [];
            st.topicQueue = Array.isArray(st.topicQueue) ? st.topicQueue : [];
            st.pageQueue = Array.isArray(st.pageQueue) ? st.pageQueue : [];
            st.donePageIds = Array.isArray(st.donePageIds) ? st.donePageIds : [];
            st.doneQuizIds = Array.isArray(st.doneQuizIds) ? st.doneQuizIds : [];
            st.doneQuizTitles = Array.isArray(st.doneQuizTitles) ? st.doneQuizTitles : [];
            st.quizPendingTitle = st.quizPendingTitle ? String(st.quizPendingTitle) : '';
            st.doneTopicIds = Array.isArray(st.doneTopicIds) ? st.doneTopicIds : [];
            st.quizCursor = Number(st.quizCursor) || 0;
            st.topicCursor = Number(st.topicCursor) || 0;
            st.pageCursor = Number(st.pageCursor) || 0;
            st.quizListIndex = Number(st.quizListIndex) || 0;
            st.navAttempts = (st.navAttempts && typeof st.navAttempts === 'object') ? st.navAttempts : { quizList: 0 };
            st.quizTabClicked = !!st.quizTabClicked;
            return st;
        } catch (e) { return null; }
    }
    function saveState(st, force) {
        if (!st || !st.classId) return;
        try {
            // 防止已停止/已重置的旧任务快照把新状态覆盖回去
            if (!force) {
                let cur = null;
                try { cur = JSON.parse(safeGet(stateKey(st.classId), '') || 'null'); } catch (e) { cur = null; }
                if (cur && typeof cur === 'object') {
                    if (cur.runId && st.runId && cur.runId !== st.runId) return;
                    if (cur.active === false && st.active !== false) return;
                }
            }
            safeSet(stateKey(st.classId), JSON.stringify(st));
        } catch (e) { }
    }
    // 任务是否仍有效（未被停止/重置覆盖）
    function runAlive(st) {
        if (!st || !st.active) return false;
        const cur = loadState(st.classId);
        if (!cur || cur.active !== true) return false;
        if (cur.runId && st.runId && cur.runId !== st.runId) return false;
        return true;
    }
    function activeState() {
        const classId = detectClassId();
        if (!classId) return null;
        const st = loadState(classId);
        if (!st || !st.active) return null;
        // 超过 8 小时的旧任务不再自动续跑，避免隔天打开课程被突然操作
        if (st.startedAt && Date.now() - Number(st.startedAt) > 8 * 60 * 60 * 1000) {
            st.active = false;
            st.phase = 'expired';
            saveState(st);
            return null;
        }
        return st;
    }
    function newState(classId, mode) {
        return {
            active: true,
            mode: mode || 'all',          // all | videoOnly
            classId: classId,
            runId: 'r' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
            phase: 'start',               // start | unit | quizList | quiz | topics | done | stopped
            navAttempts: { quizList: 0 },
            quizTabClicked: false,
            quizQueue: [],
            quizCursor: 0,
            quizIndexMode: false,
            quizListUrl: '',
            quizListCount: 0,
            quizListIndex: 0,
            topicQueue: [],
            topicCursor: 0,
            pageQueue: [],
            pageCursor: 0,
            donePageIds: [],
            doneQuizIds: [],
            doneQuizTitles: [],
            quizPendingTitle: '',
            doneTopicIds: [],
            manualPending: '',
            startedAt: Date.now()
        };
    }
    function markQuizDone(st, id) {
        if (!st) return;
        const key = String(id || detectQuizId() || location.pathname);
        if (st.doneQuizIds.indexOf(key) < 0) st.doneQuizIds.push(key);
        if (st.quizPendingTitle && st.doneQuizTitles.indexOf(st.quizPendingTitle) < 0) {
            st.doneQuizTitles.push(st.quizPendingTitle);
        }
        st.quizPendingTitle = '';
        if (st.manualPending) st.manualPending = '';
        saveState(st);
    }
    function markTopicDone(st, id) {
        if (!st) return;
        const key = String(id || '');
        if (key && st.doneTopicIds.indexOf(key) < 0) st.doneTopicIds.push(key);
        if (st.manualPending) st.manualPending = '';
        saveState(st);
    }

    /* ========================================================================
     * 5. UI：面板、设置、动作条、提示
     * ===================================================================== */
    let ui = { host: null, root: null, panel: null, status: null, log: null, actionBar: null, toastTimer: null };
    let logLines = [];

    function buildStyleText() {
        return [
            '#gxb-panel{position:absolute;right:18px;bottom:18px;width:330px!important;height:auto!important;max-height:calc(100vh - 36px);z-index:2147483000;background:#fff;border:1px solid #e3e8f0;border-radius:14px;box-shadow:0 12px 40px rgba(20,40,80,.22);font:13px/1.55 -apple-system,"Microsoft YaHei",sans-serif;color:#233;overflow:hidden;pointer-events:auto;display:flex;flex-direction:column}',
            '#gxb-panel *{box-sizing:border-box;max-width:100%}',
            '#gxb-panel .gxb-head{display:flex;align-items:center;gap:8px;padding:10px 12px;background:linear-gradient(135deg,#3a7afe,#6a5cff);color:#fff;cursor:default}',
            '#gxb-panel .gxb-title{font-weight:700;font-size:13px;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
            '#gxb-panel .gxb-ver{font-size:11px;opacity:.8}',
            '#gxb-panel .gxb-min{width:22px;height:22px;border:none;border-radius:6px;background:rgba(255,255,255,.2);color:#fff;cursor:pointer;line-height:1;font-size:15px}',
            '#gxb-panel .gxb-body{padding:10px 12px 12px;flex:1 1 auto;height:auto!important;max-height:calc(100vh - 100px);overflow:auto}',
            '#gxb-panel.gxb-mini .gxb-body{display:none}',
            '#gxb-panel .gxb-status{background:#f4f7ff;border:1px solid #e2e9ff;border-radius:8px;padding:7px 9px;margin-bottom:8px;font-size:12px;color:#2b4a8f;min-height:32px;word-break:break-all}',
            '#gxb-panel .gxb-row{display:flex;gap:6px;margin-bottom:6px;flex-wrap:nowrap}',
            '#gxb-panel .gxb-btn{flex:1 1 0%;width:auto!important;min-width:0;border:none;border-radius:8px;padding:8px 6px;font-size:12px;line-height:1.3;cursor:pointer;background:#eef2fa;color:#26406f;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
            '#gxb-panel .gxb-btn:hover{filter:brightness(.96)}',
            '#gxb-panel .gxb-btn.primary{background:linear-gradient(135deg,#3a7afe,#6a5cff);color:#fff}',
            '#gxb-panel .gxb-btn.danger{background:#ffecec;color:#b42828}',
            '#gxb-panel .gxb-btn:disabled{opacity:.55;cursor:not-allowed}',
            '#gxb-panel .gxb-log-toggle{font-size:12px;color:#6b7a99;cursor:pointer;margin-top:4px;user-select:none}',
            '#gxb-panel .gxb-log{display:none;max-height:130px;overflow:auto;background:#0f1724;color:#b8d4ff;border-radius:8px;padding:7px 8px;margin-top:6px;font:11px/1.5 Consolas,monospace;white-space:pre-wrap;word-break:break-all}',
            '#gxb-panel .gxb-log.open{display:block}',
            '#gxb-panel .gxb-log div{margin-bottom:2px}',
            '#gxb-modal{position:absolute;inset:0;background:rgba(10,20,40,.45);z-index:2147483600;display:flex;align-items:center;justify-content:center;pointer-events:auto;font:13px/1.6 -apple-system,"Microsoft YaHei",sans-serif;color:#233}',
            '#gxb-modal .gxb-box{width:440px;max-width:94vw;max-height:88vh;overflow:auto;background:#fff;border-radius:14px;padding:18px 20px;font:13px/1.6 -apple-system,"Microsoft YaHei",sans-serif;color:#233;box-sizing:border-box}',
            '#gxb-modal h3{margin:0 0 12px;font-size:16px;color:#2b4a8f}',
            '#gxb-modal label{display:block;margin:9px 0 4px;font-weight:600;font-size:12px;color:#445}',
            '#gxb-modal input[type=text],#gxb-modal input[type=password],#gxb-modal input[type=number],#gxb-modal textarea{width:100%;padding:8px 10px;border:1px solid #d7deeb;border-radius:8px;font-size:13px;outline:none}',
            '#gxb-modal input:focus,#gxb-modal textarea:focus{border-color:#3a7afe}',
            '#gxb-modal .gxb-checks{display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;margin:10px 0}',
            '#gxb-modal .gxb-checks label{display:flex;align-items:center;gap:6px;font-weight:400;margin:0;font-size:12px}',
            '#gxb-modal .gxb-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:16px}',
            '#gxb-modal .gxb-actions button{border:none;border-radius:8px;padding:9px 18px;font-size:13px;cursor:pointer}',
            '#gxb-modal .gxb-cancel{background:#eef1f6;color:#445}',
            '#gxb-modal .gxb-save{background:linear-gradient(135deg,#3a7afe,#6a5cff);color:#fff;font-weight:700}',
            '#gxb-actionbar{position:absolute;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483600;background:#1f2d4a;color:#fff;border-radius:12px;padding:12px 14px;box-shadow:0 10px 30px rgba(0,0,0,.3);font:13px/1.5 -apple-system,"Microsoft YaHei",sans-serif;max-width:92vw;display:flex;align-items:center;gap:10px;flex-wrap:wrap;pointer-events:auto;box-sizing:border-box}',
            '#gxb-actionbar .gxb-ab-text{max-width:520px}',
            '#gxb-actionbar button{border:none;border-radius:8px;padding:7px 14px;font-size:12px;cursor:pointer;background:#3a7afe;color:#fff;font-weight:600}',
            '#gxb-actionbar button.gray{background:#42506a}',
            '#gxb-actionbar button.red{background:#c0392b}',
            '#gxb-toast{position:absolute;left:50%;top:18px;transform:translateX(-50%);z-index:2147483700;background:#233;color:#fff;padding:10px 18px;border-radius:10px;font:13px/1.4 -apple-system,"Microsoft YaHei",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25);max-width:80vw;transition:opacity .3s;pointer-events:none}',
            '#gxb-preview{position:absolute;right:18px;bottom:390px;width:330px;max-height:44vh;overflow:auto;z-index:2147483000;background:#fff;border:1px solid #e3e8f0;border-radius:12px;box-shadow:0 10px 30px rgba(20,40,80,.2);font:12px/1.6 -apple-system,"Microsoft YaHei",sans-serif;color:#233;padding:10px 12px;pointer-events:auto;box-sizing:border-box}',
            '#gxb-preview .gxb-pv-head{display:flex;justify-content:space-between;font-weight:700;color:#2b4a8f;margin-bottom:6px}',
            '#gxb-preview .gxb-pv-head button{border:none;background:#eef2fa;border-radius:6px;cursor:pointer;padding:2px 8px}',
            '#gxb-preview .gxb-pv-item{margin-bottom:5px;padding-bottom:5px;border-bottom:1px dashed #eef1f6}',
            '#gxb-preview .gxb-pv-item b{color:#3a7afe}',
            '@media (max-width:400px){#gxb-panel{width:calc(100vw - 24px)!important;right:12px;bottom:12px;max-height:calc(100vh - 24px)}#gxb-preview{width:calc(100vw - 24px);right:12px;bottom:360px}}'
        ].join('\n');
    }

    function ensureUIRoot() {
        if (ui.root && ui.host && ui.host.isConnected) return ui.root;
        if (!document.body) return null;
        const host = document.createElement('div');
        host.id = 'gxb-all-root';
        host.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483000;pointer-events:none;overflow:visible';
        let root = null;
        try {
            root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
        } catch (e) {
            root = host;
        }
        const style = document.createElement('style');
        style.id = 'gxb-all-style';
        style.textContent = buildStyleText();
        root.appendChild(style);
        document.body.appendChild(host);
        ui.host = host;
        ui.root = root;
        return root;
    }

    function ensurePanel() {
        if (ui.panel && ui.panel.isConnected) return;
        const root = ensureUIRoot();
        if (!root) return;
        const panel = document.createElement('div');
        panel.id = 'gxb-panel';
        if (cfg.panelMin) panel.classList.add('gxb-mini');
        panel.innerHTML =
            '<div class="gxb-head"><span class="gxb-title">🚀 高校邦全能助手</span>' +
            '<span class="gxb-ver">v' + VERSION + '</span>' +
            '<button class="gxb-min" data-act="min" title="收起/展开">—</button></div>' +
            '<div class="gxb-body">' +
            '<div class="gxb-status" id="gxb-status">就绪。进入课程页后点「一键全自动」。</div>' +
            '<div class="gxb-row"><button class="gxb-btn primary" data-act="start">🚀 一键全自动</button>' +
            '<button class="gxb-btn" data-act="video">📹 只刷视频</button></div>' +
            '<div class="gxb-row"><button class="gxb-btn" data-act="quiz">📝 答本页测验</button>' +
            '<button class="gxb-btn" data-act="topic">💬 AI答本页讨论</button></div>' +
            '<div class="gxb-row"><button class="gxb-btn" data-act="settings">⚙️ 设置</button>' +
            '<button class="gxb-btn danger" data-act="stop">⏹ 停止</button>' +
            '<button class="gxb-btn" data-act="reset">🔄 重置</button></div>' +
            '<div class="gxb-log-toggle" id="gxb-log-toggle">运行日志 ▾</div>' +
            '<div class="gxb-log" id="gxb-log"></div>' +
            '</div>';
        root.appendChild(panel);
        ui.panel = panel;
        ui.status = $('#gxb-status', panel);
        ui.log = $('#gxb-log', panel);

        panel.addEventListener('click', function (e) {
            const btn = e.target.closest('[data-act]');
            if (!btn) return;
            const act = btn.getAttribute('data-act');
            if (act === 'min') {
                panel.classList.toggle('gxb-mini');
                cfg.panelMin = panel.classList.contains('gxb-mini');
                saveCfg(cfg);
            } else if (act === 'start') {
                startAll();
            } else if (act === 'video') {
                startVideoOnly();
            } else if (act === 'quiz') {
                handleQuizPage(true);
            } else if (act === 'topic') {
                handleTopicPage(true);
            } else if (act === 'settings') {
                showSettings();
            } else if (act === 'stop') {
                stopAll();
            } else if (act === 'reset') {
                resetProgress();
            }
        });
        const toggle = $('#gxb-log-toggle', panel);
        if (toggle) toggle.addEventListener('click', function () {
            const log = $('#gxb-log', panel);
            if (!log) return;
            log.classList.toggle('open');
            toggle.textContent = log.classList.contains('open') ? '运行日志 ▴' : '运行日志 ▾';
        });
    }

    function setStatus(msg, type) {
        const line = '[' + new Date().toLocaleTimeString() + '] ' + msg;
        if (ui.status) {
            ui.status.textContent = msg;
            ui.status.style.color = type === 'err' ? '#a12' : (type === 'warn' ? '#8a5a00' : '#2b4a8f');
        }
        console.log(TAG, msg);
        logLine(line);
    }
    function logLine(msg) {
        logLines.push(msg);
        if (logLines.length > 160) logLines.shift();
        if (!ui.log) return;
        const div = document.createElement('div');
        div.textContent = msg;
        ui.log.appendChild(div);
        while (ui.log.childNodes.length > 160) ui.log.removeChild(ui.log.firstChild);
        ui.log.scrollTop = ui.log.scrollHeight;
    }
    function toast(msg, ms) {
        try {
            const root = ensureUIRoot();
            if (!root) return;
            if (ui.toastTimer) clearTimeout(ui.toastTimer);
            let el = root.querySelector('#gxb-toast');
            if (!el) {
                el = document.createElement('div');
                el.id = 'gxb-toast';
                root.appendChild(el);
            }
            el.textContent = msg;
            el.style.opacity = '1';
            ui.toastTimer = setTimeout(function () {
                el.style.opacity = '0';
                setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 350);
            }, ms || 3200);
        } catch (e) { }
    }
    function hideActionBar() {
        const el = (ui.root && ui.root.querySelector('#gxb-actionbar')) || ui.actionBar;
        if (el && el.parentNode) el.parentNode.removeChild(el);
        ui.actionBar = null;
    }
    function showActionBar(text, buttons) {
        const root = ensureUIRoot();
        if (!root) return;
        hideActionBar();
        const bar = document.createElement('div');
        bar.id = 'gxb-actionbar';
        const span = document.createElement('span');
        span.className = 'gxb-ab-text';
        span.textContent = text;
        bar.appendChild(span);
        (buttons || []).forEach(function (b) {
            const btn = document.createElement('button');
            btn.textContent = b.label;
            if (b.style) btn.className = b.style;
            btn.addEventListener('click', function () {
                try { if (b.onClick) b.onClick(); } catch (e) { console.error(e); }
            });
            bar.appendChild(btn);
        });
        root.appendChild(bar);
        ui.actionBar = bar;
    }
    function hidePreview() {
        const el = ui.root && ui.root.querySelector('#gxb-preview');
        if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    function showAnswerPreview(questionData) {
        if (!questionData || !questionData.length) return;
        const root = ensureUIRoot();
        if (!root) return;
        hidePreview();
        const box = document.createElement('div');
        box.id = 'gxb-preview';
        let html = '<div class="gxb-pv-head"><span>📋 答案预览</span><button data-close="1">关闭</button></div>';
        questionData.forEach(function (q, i) {
            if (i >= 60) return;
            const answers = Array.isArray(q.answerList) ? q.answerList : [];
            const items = [];
            answers.forEach(function (a, ai) {
                if (isCorrectFlag(a)) {
                    const letter = String.fromCharCode(65 + ai);
                    items.push(letter + '. ' + escapeHtml(String(a.text || '').slice(0, 80)));
                }
            });
            if (!items.length) return;
            html += '<div class="gxb-pv-item"><b>第' + (i + 1) + '题</b> ' + items.join('　') + '</div>';
        });
        box.innerHTML = html;
        root.appendChild(box);
        const close = $('[data-close]', box);
        if (close) close.addEventListener('click', hidePreview);
    }

    function showSettings() {
        const root = ensureUIRoot();
        if (!root) return;
        const old = root.querySelector('#gxb-modal');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        const mask = document.createElement('div');
        mask.id = 'gxb-modal';
        mask.innerHTML =
            '<div class="gxb-box"><h3>⚙️ 高校邦全能助手设置</h3>' +
            '<label>AI 接口地址（OpenAI 兼容 /chat/completions）</label>' +
            '<input type="text" id="gxb-c-url" value="' + escapeHtml(cfg.apiUrl || '') + '" placeholder="https://api.deepseek.com/chat/completions">' +
            '<label>API Key <span style="color:#b42828">*讨论题必填</span></label>' +
            '<input type="password" id="gxb-c-key" value="' + escapeHtml(cfg.apiKey || '') + '" placeholder="sk-...">' +
            '<label>模型名称</label>' +
            '<input type="text" id="gxb-c-model" value="' + escapeHtml(cfg.model || '') + '" placeholder="deepseek-chat">' +
            '<div style="display:flex;gap:10px">' +
            '<div style="flex:1"><label>温度 (0~1.5)</label><input type="number" id="gxb-c-temp" step="0.1" min="0" max="1.5" value="' + Number(cfg.temperature) + '"></div>' +
            '<div style="flex:1"><label>讨论字数</label><input type="number" id="gxb-c-words" step="50" min="150" max="1200" value="' + Number(cfg.topicWords) + '"></div>' +
            '</div>' +
            '<label>讨论题额外要求（可留空）</label>' +
            '<textarea id="gxb-c-extra" rows="2" placeholder="例如：结合本课程内容，不要写口号">' + escapeHtml(cfg.topicExtraPrompt || '') + '</textarea>' +
            '<div class="gxb-checks">' +
            checkHtml('gxb-c-autovideo', '自动刷视频', cfg.autoVideo) +
            checkHtml('gxb-c-autopage', '自动完成图文', cfg.autoPage) +
            checkHtml('gxb-c-autoquiz', '自动处理测验', cfg.autoQuiz) +
            checkHtml('gxb-c-autotopic', '自动处理讨论', cfg.autoTopic) +
            checkHtml('gxb-c-autosubmitquiz', '测验自动交卷', cfg.autoSubmitQuiz) +
            checkHtml('gxb-c-autosubmittopic', '讨论自动发布', cfg.autoSubmitTopic) +
            checkHtml('gxb-c-videoquiz', '视频弹题自动答', cfg.videoQuiz) +
            checkHtml('gxb-c-aifallback', '答案页失败时用AI兜底', cfg.aiQuizFallback) +
            checkHtml('gxb-c-submitblanks', '有填空题仍自动交卷', cfg.submitWithBlanks) +
            checkHtml('gxb-c-skipempty', '空阶段自动跳过（无测验/讨论）', cfg.skipEmptyPhases) +
            '</div>' +
            '<div style="font-size:12px;color:#8a5a00;background:#fff8e6;border:1px solid #ffe3a8;border-radius:8px;padding:8px 10px;margin-top:8px">' +
            '⚠️ 测验自动交卷不可撤销：每套测验通常只有 1~3 次机会。脚本只在所有题都成功点选后才自动交卷，' +
            '有题没填上会停下来等你手动处理。建议先在机会多的测验上试一次。</div>' +
            '<div class="gxb-actions"><button class="gxb-cancel" id="gxb-c-cancel">取消</button>' +
            '<button class="gxb-save" id="gxb-c-save">保存</button></div></div>';
        root.appendChild(mask);
        const close = function () { if (mask.parentNode) mask.parentNode.removeChild(mask); };
        $('#gxb-c-cancel', mask).addEventListener('click', close);
        mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
        $('#gxb-c-save', mask).addEventListener('click', function () {
            const qv = function (sel) { return mask.querySelector(sel); };
            cfg.apiUrl = (qv('#gxb-c-url').value || '').trim();
            cfg.apiKey = (qv('#gxb-c-key').value || '').trim();
            cfg.model = (qv('#gxb-c-model').value || '').trim();
            const tempVal = Number(qv('#gxb-c-temp').value);
            cfg.temperature = Number.isFinite(tempVal) ? Math.min(1.5, Math.max(0, tempVal)) : 0.7;
            const wordsVal = Number(qv('#gxb-c-words').value);
            cfg.topicWords = Number.isFinite(wordsVal) ? Math.min(1200, Math.max(150, Math.round(wordsVal))) : 450;
            cfg.topicExtraPrompt = (qv('#gxb-c-extra').value || '').trim();
            cfg.autoVideo = qv('#gxb-c-autovideo').checked;
            cfg.autoPage = qv('#gxb-c-autopage').checked;
            cfg.autoQuiz = qv('#gxb-c-autoquiz').checked;
            cfg.autoTopic = qv('#gxb-c-autotopic').checked;
            cfg.autoSubmitQuiz = qv('#gxb-c-autosubmitquiz').checked;
            cfg.autoSubmitTopic = qv('#gxb-c-autosubmittopic').checked;
            cfg.videoQuiz = qv('#gxb-c-videoquiz').checked;
            cfg.aiQuizFallback = qv('#gxb-c-aifallback').checked;
            cfg.submitWithBlanks = qv('#gxb-c-submitblanks').checked;
            cfg.skipEmptyPhases = qv('#gxb-c-skipempty').checked;
            saveCfg(cfg);
            close();
            toast('✅ 设置已保存');
            setStatus('设置已保存');
        });
    }
    function checkHtml(id, label, checked) {
        return '<label><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '> ' + label + '</label>';
    }

    /* ========================================================================
     * 6. 视频/页面进度上报
     * ===================================================================== */
    function fetchJson(url, timeout) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) { } }, timeout || 20000) : null;
        return fetch(url, {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: { 'Accept': 'application/json, text/plain, */*' },
            signal: ctrl ? ctrl.signal : undefined
        }).then(function (resp) {
            if (timer) clearTimeout(timer);
            return resp.text().then(function (txt) {
                let json = null;
                try { json = JSON.parse(txt); } catch (e) { }
                return { ok: resp.ok, status: resp.status, text: txt, json: json };
            });
        }).catch(function (err) {
            if (timer) clearTimeout(timer);
            throw err;
        });
    }

    function businessFailure(text, json) {
        if (json) {
            if (json.error) return '接口 error：' + String(json.error.message || JSON.stringify(json.error)).slice(0, 80);
            if (json.success === false) return 'success=false';
            if (json.status === 'error' || json.status === 0) return 'status=error';
        }
        const t = String(text || '').trim();
        if (/^</.test(t)) return '返回了 HTML/登录页';
        if (/"success"\s*:\s*false|"error"\s*:|error_message/i.test(t)) return '返回内容包含 error';
        return '';
    }

    function extractVideoSeconds(j) {
        if (!j || typeof j !== 'object') return 0;
        const candidates = [
            j.chapter && j.chapter.video && j.chapter.video.seconds,
            j.chapter && j.chapter.video && j.chapter.video.duration,
            j.video && j.video.seconds,
            j.video && j.video.duration,
            j.data && j.data.video && j.data.video.seconds,
            j.data && j.data.video && j.data.video.duration,
            j.chapter && j.chapter.video && j.chapter.video.length,
            j.chapter && j.chapter.seconds,
            j.data && j.data.seconds,
            j.seconds
        ];
        for (let i = 0; i < candidates.length; i++) {
            const n = Number(candidates[i]);
            if (isFinite(n) && n > 0) return n;
        }
        return 0;
    }

    async function postForm(url, data) {
        const body = new URLSearchParams(data).toString();
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) { } }, 20000) : null;
        const resp = await fetch(url, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: body,
            signal: ctrl ? ctrl.signal : undefined
        });
        const text = await resp.text();
        if (timer) clearTimeout(timer);
        let json = null;
        try { json = JSON.parse(text); } catch (e) { }
        const looksLikeLogin = /<html[\s>]/i.test(text) || /cas\.gaoxiaobang\.com|统一身份认证|用户登录/i.test(text);
        return { ok: resp.ok && !looksLikeLogin, status: resp.status, text: text, json: json, loginPage: looksLikeLogin };
    }

    async function reportOneVideo(classId, rec) {
        const origin = originOf();
        const infoUrl = origin + '/class/' + classId + '/chapter/' + rec.chapterId + '/api?_=' + Date.now();
        const info = await fetchJson(infoUrl, 20000);
        if (!info.ok) throw new Error('章节接口 HTTP ' + info.status);
        if (!info.json && /<html[\s>]/i.test(info.text || '')) {
            throw new Error('接口返回了登录页，登录状态可能已失效');
        }
        const seconds = extractVideoSeconds(info.json);
        if (!seconds) logLine('⚠️ 视频 ' + rec.chapterId + ' 未解析到时长（将按 0 秒上报）');
        const logUrl = origin + '/log/video/' + rec.chapterId + '/' + classId + '/api?_=' + Date.now();
        const payload = JSON.stringify([{ state: 'listening', level: 2, ch: seconds, mh: 0 }]);
        const res = await postForm(logUrl, { data: payload });
        if (res.loginPage) throw new Error('进度上报被重定向到登录页');
        if (!res.ok) throw new Error('进度上报 HTTP ' + res.status);
        const fail = businessFailure(res.text, res.json);
        if (fail) throw new Error('进度上报被拒绝：' + fail);
        return { ok: true, status: res.status, seconds: seconds, body: (res.text || '').slice(0, 80) };
    }

    async function reportOneVideoWithRetry(classId, rec) {
        try {
            return await reportOneVideo(classId, rec);
        } catch (e) {
            await sleep(900);
            return reportOneVideo(classId, rec);
        }
    }

    async function reportVideos(classId, records) {
        if (!records.length) {
            logLine('没有找到 Video 章节');
            return { total: 0, ok: 0, fail: 0 };
        }
        setStatus('📹 正在上报 ' + records.length + ' 个视频的进度…');
        let cursor = 0, ok = 0, fail = 0;
        const concurrency = 3;
        async function worker() {
            while (cursor < records.length) {
                const rec = records[cursor++];
                try {
                    const r = await reportOneVideoWithRetry(classId, rec);
                    ok++;
                    logLine('✅ 视频 ' + rec.chapterId + ' 上报成功（' + r.seconds + '秒）');
                } catch (e) {
                    fail++;
                    logLine('❌ 视频 ' + rec.chapterId + ' 上报失败：' + (e.message || e));
                }
                setStatus('📹 视频进度 ' + (ok + fail) + '/' + records.length + '（成功 ' + ok + '）');
            }
        }
        const workers = [];
        for (let i = 0; i < Math.min(concurrency, records.length); i++) workers.push(worker());
        await Promise.all(workers);
        return { total: records.length, ok: ok, fail: fail };
    }

    async function reportPpts(classId, records) {
        if (!records.length) return { total: 0, ok: 0 };
        let ok = 0;
        for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            try {
                const infoUrl = originOf() + '/class/' + classId + '/chapter/' + rec.chapterId + '/api?_=' + Date.now();
                const info = await fetchJson(infoUrl, 15000);
                const j = info.json || {};
                const ppt = (j.chapter && j.chapter.ppt) || j.ppt || {};
                const seconds = Number(ppt.seconds || ppt.duration || 0) || 0;
                if (!seconds) continue;
                const url = originOf() + '/log/ppt/' + rec.chapterId + '/' + classId + '?ch=' + seconds + '&&mh=' + seconds;
                const resp = await fetch(url, { method: 'POST', credentials: 'include' });
                if (resp.ok) ok++;
            } catch (e) {
                logLine('⚠️ PPT课件 ' + rec.chapterId + ' 上报失败：' + (e.message || e));
            }
        }
        logLine('📄 PPT课件进度已上报 ' + ok + '/' + records.length);
        return { total: records.length, ok: ok };
    }

    async function reportPages(classId, records) {
        if (!records.length) return { total: 0, ok: 0 };
        let ok = 0;
        let cursor = 0;
        async function worker() {
            while (cursor < records.length) {
                const rec = records[cursor++];
                let done = false;
                for (let attempt = 0; attempt < 2 && !done; attempt++) {
                    try {
                        const url = originOf() + '/class/' + classId + '/chapter/' + rec.chapterId + '/api?_=' + Date.now();
                        const info = await fetchJson(url, 15000);
                        if (!info.ok) throw new Error('HTTP ' + info.status);
                        if (!info.json && /<html[\s>]/i.test(info.text || '')) throw new Error('登录页');
                        done = true;
                    } catch (e) {
                        if (attempt === 0) await sleep(800);
                    }
                }
                if (done) ok++;
            }
        }
        const workers = [];
        for (let i = 0; i < Math.min(3, records.length); i++) workers.push(worker());
        await Promise.all(workers);
        logLine('📄 图文页面已访问 ' + ok + '/' + records.length);
        return { total: records.length, ok: ok };
    }

    /* ========================================================================
     * 7. 答案读取（复用「测验题答案获取 v3.0」的思路：抓 /submission/1）
     * ===================================================================== */
    function isCorrectFlag(a) {
        if (!a) return false;
        const c = a.correct;
        return c === '1' || c === 1 || c === true || c === 'true' || c === 'True';
    }
    function getLiveQuestionList() {
        try {
            const q = W.questionList || window.questionList;
            return Array.isArray(q) ? q : null;
        } catch (e) { return null; }
    }
    function countCorrectFlags(list) {
        if (!Array.isArray(list)) return 0;
        let n = 0;
        list.forEach(function (q) {
            if (q && Array.isArray(q.answerList)) n += q.answerList.filter(isCorrectFlag).length;
        });
        return n;
    }
    function liveListHasCorrect(list) {
        return countCorrectFlags(list) > 0;
    }

    function sliceBalanced(text, start, open, close) {
        let depth = 0;
        let quote = null;
        let escape = false;
        for (let i = start; i < text.length; i++) {
            const ch = text[i];
            if (quote) {
                if (escape) { escape = false; continue; }
                if (ch === '\\') { escape = true; continue; }
                if (ch === quote) quote = null;
                continue;
            }
            if (ch === '"' || ch === "'") { quote = ch; continue; }
            if (ch === open) { depth++; continue; }
            if (ch === close) {
                depth--;
                if (depth === 0) return text.slice(start, i + 1);
            }
        }
        return '';
    }

    function parseArrayLiteral(arrText) {
        try {
            const parsed = JSON.parse(arrText);
            if (Array.isArray(parsed) && parsed.length) return parsed;
        } catch (e) { }
        try {
            // 只解析数组字面量，不执行整段页面脚本（避免副作用）
            // eslint-disable-next-line no-new-func
            const val = (new Function('return (' + arrText + ');'))();
            if (Array.isArray(val) && val.length) return val;
        } catch (e) { }
        return null;
    }

    function extractQuestionListFromHtml(html) {
        if (!html || html.indexOf('questionList') < 0) return null;
        const scripts = [];
        const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
        let m;
        while ((m = re.exec(html))) {
            if (m[1].indexOf('questionList') >= 0) scripts.push(m[1]);
        }
        let best = null;
        for (let s = 0; s < scripts.length; s++) {
            const code = scripts[s];
            const re2 = /questionList\s*=/g;
            let hit;
            while ((hit = re2.exec(code))) {
                const eq = code.indexOf('=', hit.index);
                let start = -1;
                for (let i = eq + 1; i < code.length; i++) {
                    if (code[i] === '[') { start = i; break; }
                    if (!/\s/.test(code[i])) break;
                }
                if (start < 0) continue;
                const arrText = sliceBalanced(code, start, '[', ']');
                if (!arrText) continue;
                const parsed = parseArrayLiteral(arrText);
                if (parsed) {
                    if (!best || countCorrectFlags(parsed) > countCorrectFlags(best)) best = parsed;
                }
            }
        }
        if (best && countCorrectFlags(best) > 0) return best;
        // 静态提取不完整/没有 correct 标记：退回原答案脚本的办法——在页面里执行含
        // questionList 的脚本，把变量名换成唯一名字后读取。只在需要时执行。
        const name = '__gxbAnswerKey_' + Date.now();
        for (let s = 0; s < scripts.length; s++) {
            const code = scripts[s];
            if (code.length > 300000 || /document\s*\.\s*write/i.test(code)) continue;
            try {
                const replaced = code.replace(/\bquestionList\b/g, name);
                const el = document.createElement('script');
                el.textContent = 'try{' + replaced + '\n}catch(e){console.warn("[高校邦助手] answer-script",e)}';
                (document.head || document.documentElement).appendChild(el);
                el.remove();
                let val = null;
                try { val = W[name]; } catch (e) { val = null; }
                if (!val) { try { val = window[name]; } catch (e) { } }
                try { delete W[name]; } catch (e) { }
                if (Array.isArray(val) && val.length) {
                    if (!best || countCorrectFlags(val) > countCorrectFlags(best)) best = val;
                }
            } catch (e) { }
        }
        return best;
    }

    function xhrGetText(url, timeout) {
        return new Promise(function (resolve, reject) {
            try {
                const xhr = new XMLHttpRequest();
                xhr.open('GET', url, true);
                try { xhr.withCredentials = true; } catch (e) { }
                xhr.timeout = timeout || 15000;
                xhr.onload = function () {
                    resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, text: xhr.responseText || '', url: xhr.responseURL || url });
                };
                xhr.onerror = function () { reject(new Error('XHR 网络错误')); };
                xhr.ontimeout = function () { reject(new Error('XHR 超时')); };
                xhr.send();
            } catch (e) { reject(e); }
        });
    }

    function looksLikeLoginPage(html) {
        if (!html) return false;
        const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '';
        if (/登录|统一身份认证|CAS/i.test(title)) return true;
        if (/<form[^>]+action=["'][^"']*login/i.test(html)) return true;
        if (/name=["']?password["']?/i.test(html) && /登录|login/i.test(html)) return true;
        return false;
    }

    async function fetchSubmissionAnswerList() {
        const path = location.pathname.replace(/\/+$/, '');
        if (/\/submission\//.test(path)) return null;
        // 以当前测验 URL 为基准；再兼容原始脚本的 location.href 写法
        const bases = [originOf() + path];
        try {
            const hrefClean = location.href.split('#')[0].split('?')[0].replace(/\/+$/, '');
            if (hrefClean && bases.indexOf(hrefClean) < 0) bases.push(hrefClean);
        } catch (e) { }
        const attempts = [1, 2, 3];
        for (let b = 0; b < bases.length; b++) {
            for (let i = 0; i < attempts.length; i++) {
                const url = bases[b] + '/submission/' + attempts[i];
                let html = '';
                // 先按原脚本的方式用 XHR 取（兼容性最好）
                try {
                    const r = await xhrGetText(url, 15000);
                    if (r.ok && r.text) html = r.text;
                } catch (e) {
                    logLine('答案页 XHR 尝试失败：' + attempts[i] + ' → ' + (e.message || e));
                }
                // XHR 不行再用 fetch
                if (!html) {
                    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                    const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) { } }, 15000) : null;
                    try {
                        const resp = await fetch(url, {
                            method: 'GET',
                            credentials: 'include',
                            cache: 'no-store',
                            headers: { 'Accept': 'text/html,application/xhtml+xml' },
                            signal: ctrl ? ctrl.signal : undefined
                        });
                        if (timer) clearTimeout(timer);
                        if (resp.ok) html = await resp.text();
                    } catch (e) {
                        if (timer) clearTimeout(timer);
                        logLine('答案页 fetch 尝试失败：' + attempts[i] + ' → ' + (e.message || e));
                    }
                }
                if (!html) continue;

                // 关键：先尝试提取，不能因为页面里出现“登录”字样就提前判死刑
                const list = extractQuestionListFromHtml(html);
                if (list) {
                    logLine('📥 已从答案页读取 ' + list.length + ' 道题（' + url.replace(originOf(), '') + '）');
                    return list;
                }
                if (looksLikeLoginPage(html)) {
                    logLine('⚠️ 答案页确实跳到了登录页（' + html.length + ' 字节），请重新登录后再试');
                    return null;
                }
                if (html.indexOf('questionList') >= 0) {
                    const pos = html.indexOf('questionList');
                    logLine('答案页 questionList 片段：' + html.slice(pos, pos + 180).replace(/\s+/g, ' '));
                } else {
                    logLine('答案页里完全没有 questionList 字段（' + html.length + ' 字节）');
                }
                if (i === 0 && b === 0) {
                    logLine('答案页已返回（' + html.length + ' 字节，' + url.replace(originOf(), '') + '），但没解析出 questionList，继续尝试…');
                }
            }
        }
        return null;
    }

    async function getQuizAnswerData() {
        const live = getLiveQuestionList();
        const liveCount = countCorrectFlags(live);
        if (liveCount > 0) {
            logLine('📥 当前页自带正确答案（' + liveCount + ' 个正确标记），直接使用');
            return { list: live, source: 'live' };
        }
        const submitted = await fetchSubmissionAnswerList();
        if (submitted) {
            const subCount = countCorrectFlags(submitted);
            logLine('答案页正确标记数：' + subCount);
            return { list: submitted, source: 'submission' };
        }
        if (live && live.length) return { list: live, source: 'liveNoCorrect' };
        return null;
    }

    /* ========================================================================
     * 8. 测验页面：填答案、交卷、切换下一套
     * ===================================================================== */
    let quizBusy = false;
    let manualTimer = null;
    function clearManualTimer() {
        if (manualTimer) { try { clearInterval(manualTimer); } catch (e) { } manualTimer = null; }
    }

    function getQuestionContainers() {
        return getQuestionItems();
    }
    function getOptionIcons(container) {
        let icons = $$('i[answer_id]', container);
        if (!icons.length) icons = $$('[answer_id]', container);
        if (!icons.length) icons = $$('.answer', container);
        return icons;
    }
    function findOptionIconById(id, container) {
        const root = container || document;
        let icon = null;
        try { icon = $('i[answer_id="' + cssEscape(id) + '"]', root); } catch (e) { }
        if (!icon) icon = $$('[answer_id]', root).find(function (el) { return String(el.getAttribute('answer_id')) === String(id); });
        if (!icon && !container) {
            icon = $$('[answer_id]').find(function (el) { return String(el.getAttribute('answer_id')) === String(id); }) || null;
        }
        return icon;
    }
    function isOptionSelected(icon) {
        if (!icon) return false;
        const check = function (el) {
            if (!el) return false;
            const cls = String(el.className || '');
            if (/\bchecked\b/.test(cls)) return true;
            if (/radio-selected|check-selected|(^|\s)selected(\s|$)/.test(cls)) return true;
            if (el.getAttribute && el.getAttribute('aria-checked') === 'true') return true;
            return false;
        };
        if (check(icon)) return true;
        try {
            if (check(icon.closest('.answer'))) return true;
            if (check(icon.closest('label'))) return true;
        } catch (e) { }
        return false;
    }
    function clickOption(icon) {
        if (!icon) return false;
        if (isOptionSelected(icon)) return true;
        try { icon.click(); } catch (e) { }
        if (!isOptionSelected(icon)) {
            try {
                ['mousedown', 'mouseup'].forEach(function (type) {
                    icon.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
                });
            } catch (e) { }
        }
        return isOptionSelected(icon);
    }

    function countBlankInputs() {
        const root = quizPaperRoot() || document;
        return $$('input.quiz-input, .question-item input[type="text"], .question-item textarea', root)
            .filter(function (el) { return !el.disabled && visible(el); }).length;
    }

    function questionKeyOf(el) {
        if (!el || !el.getAttribute) return '';
        return el.getAttribute('question_id') || el.getAttribute('data-question-id') ||
            (el.querySelector && (function () {
                const w = el.querySelector('[question_id], .answer-wap[question_id]');
                return w ? (w.getAttribute('question_id') || '') : '';
            })()) || '';
    }

    function applyQuestionList(list) {
        const containers = getQuestionContainers();
        const byQid = {};
        containers.forEach(function (c) {
            const k = questionKeyOf(c);
            if (k) byQid[String(k)] = c;
        });
        const plan = [];
        const missing = [];
        let indexFallbackUsed = 0;
        list.forEach(function (question, idx) {
            const answers = Array.isArray(question.answerList) ? question.answerList : [];
            const correctIdxs = [];
            answers.forEach(function (a, ai) { if (isCorrectFlag(a)) correctIdxs.push(ai); });
            if (!correctIdxs.length) { missing.push(idx + 1); return; }
            const qid = question.questionId != null ? question.questionId : (question.question_id != null ? question.question_id : '');
            const container = (qid && byQid[String(qid)]) ? byQid[String(qid)] : (containers[idx] || null);
            const icons = container ? getOptionIcons(container) : [];
            const picked = [];
            correctIdxs.forEach(function (ai) {
                const a = answers[ai] || {};
                const aid = (a.answerId != null ? a.answerId : (a.answer_id != null ? a.answer_id : a.id));
                let icon = aid != null ? findOptionIconById(aid, container) : null;
                if (!icon && container && a.text) {
                    const target = normText(a.text);
                    if (target.length >= 2) {
                        icon = getOptionIcons(container).find(function (el) {
                            const box = el.closest('.answer') || el;
                            const t = normText(box.innerText);
                            return t && (t.indexOf(target) >= 0 || target.indexOf(t) >= 0);
                        }) || null;
                    }
                }
                if (!icon && icons[ai] && answers.length === icons.length) {
                    icon = icons[ai];
                    indexFallbackUsed++;
                }
                if (icon) picked.push(icon);
            });
            if (!picked.length) { missing.push(idx + 1); return; }
            plan.push({ qIndex: idx + 1, expected: correctIdxs.length, icons: picked, container: container });
        });
        if (indexFallbackUsed) logLine('⚠️ 有 ' + indexFallbackUsed + ' 个答案按选项序号兜底匹配，请核对');

        let clicked = 0;
        plan.forEach(function (p) {
            p.icons.forEach(function (icon) {
                if (clickOption(icon)) clicked++;
            });
        });
        return { plan: plan, missing: missing, clicked: clicked };
    }

    async function verifyApplied(plan) {
        await sleep(320);
        const bad = [];
        const containers = getQuestionContainers();
        plan.forEach(function (p) {
            // 重新查 DOM，避免重渲染后旧节点失效导致误判；要求勾选数正好等于预期
            const container = (p.container && p.container.isConnected) ? p.container : (containers[p.qIndex - 1] || null);
            const icons = container ? getOptionIcons(container) : p.icons;
            let selected = 0;
            icons.forEach(function (icon) { if (isOptionSelected(icon)) selected++; });
            if (selected !== p.expected) bad.push(p.qIndex);
        });
        return bad;
    }

    function findConfirmButton() {
        const direct = ['.gxb-dialog-footer .gxb-sure', '.gxb-dialog-footer .gxb-btn-sure', '.gxb-sure', '.gxb-btn-sure', '.btn.gxb-sure'];
        for (let i = 0; i < direct.length; i++) {
            const el = $(direct[i]);
            if (visible(el)) return el;
        }
        const dialogs = $$('[class*="dialog"],[class*="confirm"],[class*="pop"],[class*="modal"]').filter(visible);
        for (let d = 0; d < dialogs.length; d++) {
            const cands = $$('i,a,button,div,span', dialogs[d]);
            for (let c = 0; c < cands.length; c++) {
                const t = textOf(cands[c]);
                if (t && t.length <= 8 && /^(确认|确定|继续提交|是|提交)$/.test(t) && visible(cands[c])) return cands[c];
            }
        }
        return null;
    }

    function findQuizSubmitButton() {
        const direct = ['#quizSubmit', '.quiz-option .gxb-btn-pri', '#quizPaper .gxb-btn-pri', '.quiz-footer .gxb-btn-pri'];
        for (let i = 0; i < direct.length; i++) {
            const el = $(direct[i]);
            if (visible(el)) return el;
        }
        const cands = $$('button,a,i,div[class*="btn"],span[class*="btn"]').filter(visible);
        for (let c = 0; c < cands.length; c++) {
            const t = textOf(cands[c]);
            if (t && t.length <= 8 && /^(交卷|提交|提交试卷|交卷并查看成绩)$/.test(t)) return cands[c];
        }
        return null;
    }

    // 尽量点最内层的可点元素（站点有时把事件绑在 <a>/<i> 上，而不是外层 div）
    function clickDeepest(el) {
        if (!el) return false;
        let target = el;
        try {
            const kids = $$('a,button,i', el).filter(visible);
            if (kids.length) target = kids[kids.length - 1];
        } catch (e) { }
        try { target.click(); return true; } catch (e) { return false; }
    }

    async function submitQuizPaper() {
        const btn = findQuizSubmitButton();
        if (!btn) return { ok: false, why: '找不到「交卷/提交」按钮' };
        clickDeepest(btn);
        let sure = null;
        for (let i = 0; i < 20; i++) {
            await sleep(200);
            sure = findConfirmButton();
            if (sure) break;
        }
        if (!sure) {
            // 有可能站点没有二次确认，直接提交成功的
            return { ok: true, confirmed: false, why: '未出现确认弹窗，可能已直接提交' };
        }
        sure.click();
        return { ok: true, confirmed: true };
    }

    let inlineSubmittedCheckedAt = 0;
    let inlineSubmittedCache = false;
    let inlineSubmittedUrl = '';

    function quizSubmittedState() {
        // 同一文档内换测验（SPA）时重置缓存，避免把上一套的“已提交”带过来
        if (inlineSubmittedUrl !== location.pathname) {
            inlineSubmittedUrl = location.pathname;
            inlineSubmittedCache = false;
            inlineSubmittedCheckedAt = 0;
        }
        if (/\/submission\//.test(location.pathname)) return { submitted: true, why: '结果页' };
        const boxes = ['.quiz-submission-bg', '.quiz-sub-more', '.quiz-sub-finish', '.score-publish'];
        for (let i = 0; i < boxes.length; i++) {
            if (visible($(boxes[i]))) return { submitted: true, why: '成绩区块' };
        }
        const submitBtn = findQuizSubmitButton();
        const trueMark = $('#quizPaper .answer i.true, .question-item .answer i.true, #quizPaper i.true');
        if (!submitBtn && trueMark) return { submitted: true, why: '已批改且无提交键' };
        try {
            const sub = W.submission;
            if (sub && String(sub.status || '').toLowerCase() === 'submitted') return { submitted: true, why: 'submission.status' };
        } catch (e) { }
        // 没提交键时周期性检查一次（不能只查一次，页面可能晚渲染）
        if (!submitBtn && Date.now() - inlineSubmittedCheckedAt > 3000) {
            inlineSubmittedCheckedAt = Date.now();
            try {
                const html = document.documentElement.innerHTML.slice(0, 800000);
                inlineSubmittedCache = /"status"\s*:\s*"submitted"/.test(html);
            } catch (e) { }
            if (!inlineSubmittedCache) {
                try {
                    const paperText = textOf($('#quizPaper') || $('.quiz-content') || $('.quiz-paper'));
                    if (/已提交|查看解析|答题记录|重新考试/.test(paperText.slice(0, 20000))) inlineSubmittedCache = true;
                } catch (e) { }
            }
        }
        if (!submitBtn && inlineSubmittedCache) return { submitted: true, why: '内联/页面文案 submitted' };
        return { submitted: false, why: '' };
    }

    async function waitQuizResult(timeout) {
        const t0 = Date.now();
        while (Date.now() - t0 < (timeout || 15000)) {
            if (/\/submission\//.test(location.pathname)) return true;
            if (visible($('.quiz-submission-bg')) || visible($('.quiz-sub-more')) ||
                visible($('.quiz-sub-finish')) || visible($('.score-publish'))) return true;
            const submitBtn = findQuizSubmitButton();
            const trueMark = $('#quizPaper i.true, .question-item i.true');
            if (!submitBtn && trueMark) return true;
            await sleep(400);
        }
        return false;
    }

    function currentQuizKey() {
        return detectQuizId() || location.pathname;
    }

    function gotoNextQuiz(st) {
        clearManualTimer();
        hideActionBar();
        hidePreview();
        if (!st || !st.active) return;
        if (!runAlive(st)) { setStatus('任务已停止，不再跳转', 'warn'); return; }
        if (st.quizIndexMode) {
            // 列表项会随着提交而减少/变化，不能按递增序号点；返回列表后由
            // handleQuizListPage 按 doneQuizTitles 选第一个还没处理的项。
            st.phase = 'quizList';
            saveState(st);
            setStatus('➡️ 返回测验列表，继续下一套…');
            location.href = st.quizListUrl || (originOf() + '/class/' + st.classId + '/quiz');
            return;
        }
        st.quizCursor = Number(st.quizCursor) || 0;
        for (let guard = 0; guard < 500; guard++) {
            if (st.quizCursor >= st.quizQueue.length) break;
            const next = st.quizQueue[st.quizCursor];
            if (next && st.doneQuizIds.indexOf(String(next.id)) >= 0) { st.quizCursor++; continue; }
            if (next && next.url) {
                st.phase = 'quiz';
                saveState(st);
                setStatus('➡️ 下一套测验：' + (next.title || next.id || ''));
                location.href = next.url;
                return;
            }
            st.quizCursor++;
        }
        saveState(st);
        startTopicsPhase();
    }

    function manualAdvanceQuiz(st) {
        clearManualTimer();
        hideActionBar();
        hidePreview();
        if (!st) { setStatus('本页已处理完成'); return; }
        markQuizDone(st, currentQuizKey());
        st.quizCursor = Number(st.quizCursor) || 0;
        st.quizCursor++;
        saveState(st);
        gotoNextQuiz(st);
    }

    async function handleQuizPage(adHoc) {
        if (quizBusy) return;
        const st = activeState();
        if (!st && !adHoc) return;
        if (st && !adHoc && st.phase !== 'quiz') {
            setStatus('当前不在测验阶段，未自动作答（可点「答本页测验」）');
            return;
        }
        quizBusy = true;
        clearManualTimer();
        hideActionBar();
        hidePreview();
        try {
            setStatus('📝 正在识别测验页面…');
            const ready = await waitFor(function () { return hasQuizPaper() || quizSubmittedState().submitted; }, 25000, 400);
            if (!ready) {
                if (!adHoc && st) {
                    setStatus('⚠️ 测验页加载超时，跳过本套继续下一套', 'warn');
                    markQuizDone(st, currentQuizKey());
                    if (!st.quizIndexMode) {
                        st.quizCursor = Number(st.quizCursor) || 0;
                        st.quizCursor++;
                    }
                    saveState(st);
                    await sleep(800);
                    gotoNextQuiz(st);
                } else {
                    setStatus('⚠️ 测验页面加载超时，请点「答本页测验」重试', 'warn');
                }
                return;
            }
            const submitted = quizSubmittedState();
            if (submitted.submitted) {
                setStatus('✅ 本套测验已提交（' + submitted.why + '），跳过');
                if (st) { markQuizDone(st, currentQuizKey()); st.quizCursor = Number(st.quizCursor) || 0; st.quizCursor++; saveState(st); }
                if (!adHoc && st) { await sleep(600); gotoNextQuiz(st); }
                return;
            }

            setStatus('📥 正在读取官方答案…');
            const data = await getQuizAnswerData();
            if (!adHoc && !runAlive(st)) { setStatus('已停止，不再填答案', 'warn'); return; }
            if (!data || !data.list || !data.list.length) {
                setStatus('⚠️ 没有取到答案（答案页无 questionList）', 'warn');
                if (cfg.aiQuizFallback) {
                    const done = await aiFillQuizByDom();
                    if (done && done.ok) {
                        await afterQuizFilled(st, adHoc, { list: null, missing: [], blanks: 0 });
                        return;
                    }
                    if (done && done.missing && done.missing.length) {
                        setStatus('⚠️ AI 兜底只填上了部分题目（未填：第 ' + done.missing.join('、') + ' 题）', 'warn');
                        showActionBar('AI 只填上部分题目，已停止自动交卷。请手动补全后提交。', [
                            { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                            { label: '停止', style: 'red', onClick: stopAll }
                        ]);
                        return;
                    }
                }
                showActionBar('未能自动获取答案，请手动完成本套测验后点「下一个」。', [
                    { label: '下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                    { label: '跳过', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }

            setStatus('✏️ 正在填答案（共 ' + data.list.length + ' 题）…');
            const applied = applyQuestionList(data.list);
            const bad = await verifyApplied(applied.plan);
            const missing = applied.missing.concat(bad).filter(function (v, i, a) { return a.indexOf(v) === i; });
            const blanks = countBlankInputs();
            // 页面上实际题目可能比答案页多（答案页只含可作答部分），多出来的也算未填
            const domCount = getQuestionContainers().length;
            for (let qi = data.list.length; qi < domCount; qi++) {
                if (missing.indexOf(qi + 1) < 0) missing.push(qi + 1);
            }
            missing.sort(function (a, b) { return a - b; });
            const total = Math.max(data.list.length, domCount);
            const answered = Math.max(0, total - missing.length);
            logLine('答案来源：' + data.source + '；成功点选 ' + applied.clicked + ' 次；覆盖 ' + answered + '/' + total + ' 题' +
                (missing.length ? '；未填：第 ' + missing.join('、') + ' 题' : '') +
                (blanks ? '；另有 ' + blanks + ' 个填空/输入框' : ''));

            if (missing.length) {
                setStatus('⚠️ 有 ' + missing.length + ' 题未填上（第 ' + missing.join('、') + ' 题）', 'warn');
                if (cfg.aiQuizFallback) {
                    const aiDone = await aiFillQuizByDom();
                    if (aiDone && aiDone.ok) {
                        logLine('AI 兜底已补填全部题目');
                        const blanksNow = countBlankInputs();
                        if (blanksNow && !cfg.submitWithBlanks) {
                            setStatus('⚠️ AI 补填后仍有 ' + blanksNow + ' 个填空/输入框未填', 'warn');
                            showActionBar('AI 补填后仍有 ' + blanksNow + ' 个填空/输入框未填，请手动填写后提交。', [
                                { label: '仍然自动交卷', style: 'gray', onClick: function () { doAutoSubmitQuiz(st, adHoc); } },
                                { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                                { label: '停止', style: 'red', onClick: stopAll }
                            ]);
                            return;
                        }
                        await afterQuizFilled(st, adHoc, { list: data.list, missing: [], blanks: blanksNow });
                        return;
                    }
                }
                showActionBar('有 ' + missing.length + ' 题没填上，已停止自动交卷，请手动补全后提交。', [
                    { label: '仍然自动交卷', style: 'gray', onClick: function () { doAutoSubmitQuiz(st, adHoc); } },
                    { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                showAnswerPreview(data.list);
                return;
            }
            if (blanks && !cfg.submitWithBlanks) {
                setStatus('⚠️ 本套有 ' + blanks + ' 个填空/输入框未填，已停止自动交卷', 'warn');
                showActionBar('本套有 ' + blanks + ' 个填空题（答案页不含填空答案），请手动填写后提交。', [
                    { label: '仍然自动交卷', style: 'gray', onClick: function () { doAutoSubmitQuiz(st, adHoc); } },
                    { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                showAnswerPreview(data.list);
                return;
            }
            if (!adHoc && !runAlive(st)) { setStatus('已停止，不再继续处理测验', 'warn'); return; }
            await afterQuizFilled(st, adHoc, { list: data.list, missing: missing, blanks: blanks });
        } catch (e) {
            console.error(TAG, e);
            setStatus('❌ 测验处理异常：' + (e.message || e), 'err');
        } finally {
            quizBusy = false;
        }
    }

    async function afterQuizFilled(st, adHoc, info) {
        const total = info.list ? info.list.length : getQuestionContainers().length;
        setStatus('✅ 已填好 ' + total + ' 题');
        if (info.missing && info.missing.length) {
            showAnswerPreview(info.list);
            return;
        }
        if (cfg.autoSubmitQuiz) {
            await doAutoSubmitQuiz(st, adHoc);
            return;
        }
        // 手动提交模式
        showAnswerPreview(info.list);
        showActionBar(adHoc
            ? '✅ 答案已填好，请检查后手动点击「交卷」。'
            : '✅ 答案已填好，请检查后手动点击「交卷」。提交成功后脚本会自动继续。', [
            { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
            { label: '停止', style: 'red', onClick: stopAll }
        ]);
        waitManualQuizSubmit(st, adHoc);
    }

    async function doAutoSubmitQuiz(st, adHoc) {
        clearManualTimer();
        hidePreview();
        if (!adHoc && !runAlive(st)) {
            setStatus('已停止，不再自动交卷', 'warn');
            return;
        }
        setStatus('🚀 正在自动交卷…');
        const r = await submitQuizPaper();
        if (!r.ok) {
            setStatus('⚠️ 交卷失败：' + r.why, 'warn');
            showActionBar('交卷失败：' + r.why + '（答案已填好，请手动点提交）', [
                { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                { label: '停止', style: 'red', onClick: stopAll }
            ]);
            return;
        }
        // 没等到确认弹窗时，先确认页面是不是真的交上去了；提交键还在就说明没交成。
        if (!r.confirmed) {
            await sleep(800);
            const stillThere = findQuizSubmitButton();
            if (stillThere && !quizSubmittedState().submitted) {
                setStatus('⚠️ 未出现交卷确认弹窗，疑似未提交', 'warn');
                showActionBar('没有等到交卷确认弹窗，可能还没提交成功。请手动点「交卷 + 确认」。', [
                    { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                    { label: '重试交卷', onClick: function () { doAutoSubmitQuiz(st, adHoc); } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }
        }
        if (!adHoc && !runAlive(st)) { setStatus('已停止，交卷结果未继续处理', 'warn'); return; }
        const seen = await waitQuizResult(15000);
        const reallySubmitted = seen || quizSubmittedState().submitted;
        logLine('交卷：' + (reallySubmitted ? '已看到结果页/成绩' : '已点确认，但未确认结果'));
        if (!reallySubmitted) {
            setStatus('⚠️ 交卷状态未确认，请手动检查', 'warn');
            showActionBar('交卷状态未确认：没看到结果页/成绩。请手动检查是否已提交，或点「重试交卷」。', [
                { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                { label: '重试交卷', onClick: function () { doAutoSubmitQuiz(st, adHoc); } },
                { label: '停止', style: 'red', onClick: stopAll }
            ]);
            return;
        }
        toast('✅ 本套测验已提交');
        if (!adHoc && st) {
            if (!runAlive(st)) { setStatus('任务已停止，保留当前页', 'warn'); return; }
            markQuizDone(st, currentQuizKey());
            st.quizCursor = Number(st.quizCursor) || 0;
            st.quizCursor++;
            saveState(st);
            await sleep(1200);
            gotoNextQuiz(st);
        } else {
            setStatus('✅ 本套测验已提交');
            hideActionBar();
        }
    }

    function waitManualQuizSubmit(st, adHoc) {
        clearManualTimer();
        const start = Date.now();
        manualTimer = setInterval(function () {
            if (Date.now() - start > 20 * 60 * 1000) {
                clearManualTimer();
                setStatus('⚠️ 手动提交等待超时，可点「我已提交/下一个」继续', 'warn');
                showActionBar('等待手动提交超时。请确认是否已提交，然后点「我已提交/下一个」。', [
                    { label: '我已提交/下一个', style: 'gray', onClick: function () { manualAdvanceQuiz(st); } },
                    { label: '继续等待', onClick: function () { waitManualQuizSubmit(st, adHoc); } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }
            if (!adHoc && (!st || !runAlive(st))) { clearManualTimer(); return; }
            if (quizSubmittedState().submitted) {
                clearManualTimer();
                hideActionBar();
                hidePreview();
                toast('✅ 检测到测验已提交');
                if (!adHoc && st) {
                    if (!runAlive(st)) return;
                    markQuizDone(st, currentQuizKey());
                    st.quizCursor = Number(st.quizCursor) || 0;
                    st.quizCursor++;
                    saveState(st);
                    setTimeout(function () { gotoNextQuiz(st); }, 800);
                }
            }
        }, 1000);
    }

    /* ========================================================================
     * 9. AI 通用调用
     * ===================================================================== */
    function buildChatUrl(raw) {
        let u = String(raw || '').trim().replace(/\/+$/, '');
        if (!u) return '';
        if (/\/chat\/completions$/i.test(u)) return u;
        if (/\/v1$/i.test(u)) return u + '/chat/completions';
        if (/\/completions$/i.test(u)) return u;
        return u + '/chat/completions';
    }

    function extractChatText(data) {
        if (!data) return '';
        if (data.error) {
            const msg = (data.error && data.error.message) || JSON.stringify(data.error);
            throw new Error('AI 接口返回错误：' + msg);
        }
        let v = null;
        if (data.choices && data.choices.length) {
            const c = data.choices[0] || {};
            v = c.message ? c.message.content : (c.text != null ? c.text : c.delta && c.delta.content);
        }
        if (v == null) v = data.output_text;
        if (v == null && data.output) {
            try {
                const arr = Array.isArray(data.output) ? data.output : [];
                for (let i = 0; i < arr.length; i++) {
                    const content = arr[i] && arr[i].content;
                    if (Array.isArray(content)) {
                        const t = content.map(function (x) { return x && (x.text || x.content || ''); }).join('');
                        if (t) { v = t; break; }
                    }
                }
            } catch (e) { }
        }
        if (Array.isArray(v)) v = v.map(function (x) { return typeof x === 'string' ? x : (x && x.text) || ''; }).join('');
        if (v && typeof v === 'object') v = v.text || v.content || '';
        return String(v == null ? '' : v).trim();
    }

    function aiChat(messages, opts) {
        const c = Object.assign({}, cfg, opts || {});
        if (!c.apiKey) return Promise.reject(new Error('未配置 API Key，请点面板「设置」填写'));
        const url = buildChatUrl(c.apiUrl);
        if (!url) return Promise.reject(new Error('未配置 AI 接口地址'));
        const body = {
            model: c.model || 'deepseek-chat',
            messages: messages,
            temperature: Number(c.temperature)
        };
        if (c.maxTokens) body.max_tokens = c.maxTokens;
        if (c.jsonMode) body.response_format = { type: 'json_object' };
        const timeout = c.timeout || 90000;
        return new Promise(function (resolve, reject) {
            GM_xmlhttpRequest({
                method: 'POST',
                url: url,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + c.apiKey
                },
                data: JSON.stringify(body),
                timeout: timeout,
                onload: function (resp) {
                    if (resp.status < 200 || resp.status >= 300) {
                        reject(new Error('HTTP ' + resp.status + '：' + String(resp.responseText || '').slice(0, 200)));
                        return;
                    }
                    try {
                        const data = JSON.parse(resp.responseText);
                        const txt = extractChatText(data);
                        if (!txt) {
                            const hint = data.choices && data.choices[0] && data.choices[0].message &&
                                data.choices[0].message.reasoning_content ? '（只有思考内容，建议换非推理模型）' : '';
                            reject(new Error('AI 返回为空' + hint));
                            return;
                        }
                        resolve(txt);
                    } catch (e) {
                        reject(new Error('AI 响应解析失败：' + (e.message || e)));
                    }
                },
                onerror: function () { reject(new Error('AI 网络请求失败')); },
                ontimeout: function () { reject(new Error('AI 请求超时')); }
            });
        });
    }

    async function aiChatRetry(messages, opts, retries) {
        const n = retries == null ? 2 : retries;
        let lastErr = null;
        for (let i = 0; i <= n; i++) {
            try {
                return await aiChat(messages, opts);
            } catch (e) {
                lastErr = e;
                if (i < n) { logLine('AI 调用失败，2 秒后重试（' + (i + 1) + '/' + n + '）：' + (e.message || e)); await sleep(2000); }
            }
        }
        throw lastErr || new Error('AI 调用失败');
    }

    function cleanAIText(txt) {
        let t = String(txt || '').trim();
        t = t.replace(/^```[a-zA-Z]*\s*/g, '').replace(/```$/g, '').trim();
        t = t.replace(/^(回复|回答|答案|正文)[：:]\s*/g, '').trim();
        t = t.replace(/\*\*/g, '').replace(/^#{1,6}\s*/gm, '').replace(/\r/g, '');
        t = t.replace(/^["'“”]|["'“”]$/g, '').trim();
        return t;
    }

    function extractJsonObject(txt) {
        if (!txt) return null;
        const t = String(txt).replace(/^```[a-zA-Z]*\s*/g, '').replace(/```$/g, '').trim();
        const a = t.indexOf('{');
        const b = t.lastIndexOf('}');
        if (a < 0 || b <= a) return null;
        try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
    }

    /* ========================================================================
     * 10. 测验 AI 兜底（可选，默认关闭）
     * ===================================================================== */
    function parseLetters(str, optionCount) {
        const out = [];
        const s = String(str || '').toUpperCase();
        const matches = s.match(/[A-H]/g) || [];
        matches.forEach(function (ch) {
            const idx = ch.charCodeAt(0) - 65;
            if (idx >= 0 && idx < optionCount && out.indexOf(idx) < 0) out.push(idx);
        });
        return out;
    }

    async function aiFillQuizByDom() {
        if (!cfg.apiKey) { logLine('AI 兜底跳过：未配置 API Key'); return { ok: false }; }
        const containers = getQuestionContainers();
        if (!containers.length) return { ok: false };
        const lines = [];
        const meta = [];
        containers.forEach(function (item, i) {
            const titleEl = $('.quiz-title', item) || $('.question-title', item);
            const typeText = textOf($('.quiz-type', item));
            const optionEls = $$('.answer', item);
            const opts = optionEls.map(function (opt, k) {
                const clone = opt.cloneNode(true);
                $$('i,input', clone).forEach(function (e) { if (e.parentNode) e.parentNode.removeChild(e); });
                return String.fromCharCode(65 + k) + '. ' + textOf(clone);
            });
            const blankInputs = $$('input.quiz-input, input[type="text"], textarea', item).filter(visible);
            meta.push({ item: item, type: typeText, blanks: blankInputs.length });
            if (blankInputs.length) {
                lines.push('第' + (i + 1) + '题【填空】' + textOf(titleEl));
            } else {
                lines.push('第' + (i + 1) + '题【' + (typeText || '选择') + '】' + textOf(titleEl) + '\n' + opts.join('\n'));
            }
        });
        const prompt = '你是考试答题助手。请回答下面测验，只输出 JSON，不要解释。\n' +
            '格式：{"answers":["A","AC",...]}，每题一个字符串：单选题/判断题写一个字母（A/B/C/D），多选题连写多个字母，填空题写答案文字（多个空用 + 分隔）。\n' +
            '答案数量必须等于题目数量，按顺序排列。\n\n' + lines.join('\n\n');
        let reply;
        try {
            try {
                reply = await aiChatRetry([
                    { role: 'system', content: '你是一个考试答题助手，只返回 JSON。' },
                    { role: 'user', content: prompt }
                ], { temperature: 0.1, maxTokens: 4000, jsonMode: true }, 1);
            } catch (e) {
                // 部分 OpenAI 兼容接口不支持 response_format，去掉 jsonMode 再试一次
                if (!/response_format|json.?mode|invalid|400|不支持/i.test(String(e.message || e))) throw e;
                logLine('AI 接口不支持 JSON 模式，改用普通模式重试');
                reply = await aiChatRetry([
                    { role: 'system', content: '你是一个考试答题助手，只返回 JSON。' },
                    { role: 'user', content: prompt }
                ], { temperature: 0.1, maxTokens: 4000 }, 1);
            }
        } catch (e) {
            logLine('AI 兜底失败：' + (e.message || e));
            return { ok: false };
        }
        const obj = extractJsonObject(reply);
        const answers = obj && Array.isArray(obj.answers) ? obj.answers : null;
        if (!answers) { logLine('AI 兜底返回格式不正确'); return { ok: false }; }
        let filled = 0;
        containers.forEach(function (item, i) {
            const ans = answers[i];
            if (ans == null) return;
            const m = meta[i];
            if (m && m.blanks) {
                const inputs = $$('input.quiz-input, input[type="text"], textarea', item).filter(visible);
                const vals = String(ans).split(/[+＋]/).map(function (s) { return s.trim(); }).filter(Boolean);
                inputs.forEach(function (el, k) {
                    if (vals[k] == null) return;
                    try {
                        el.focus();
                        el.value = vals[k];
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        el.blur();
                        filled++;
                    } catch (e) { }
                });
                return;
            }
            const icons = getOptionIcons(item);
            const idxs = parseLetters(ans, icons.length);
            idxs.forEach(function (idx) { if (clickOption(icons[idx])) filled++; });
        });
        await sleep(300);
        // 校验：AI 可能漏题，必须确认每一题都已有选择/填写
        const missing = [];
        containers.forEach(function (item, i) {
            const m = meta[i];
            if (m && m.blanks) {
                const inputs = $$('input.quiz-input, input[type="text"], textarea', item).filter(visible);
                const empty = inputs.filter(function (el) { return !String(el.value || '').trim(); }).length;
                if (empty) missing.push(i + 1);
            } else {
                const icons = getOptionIcons(item);
                if (!icons.some(isOptionSelected)) missing.push(i + 1);
            }
        });
        return { ok: filled > 0 && missing.length === 0, filled: filled, missing: missing };
    }

    /* ========================================================================
     * 11. 测验列表：自动发现 + 自动切换
     * ===================================================================== */
    function walkJsonForQuiz(obj, out, depth, seen) {
        if (!obj || typeof obj !== 'object' || depth > 6 || seen.has(obj)) return;
        seen.add(obj);
        if (Array.isArray(obj)) {
            obj.slice(0, 300).forEach(function (v) { walkJsonForQuiz(v, out, depth + 1, seen); });
            return;
        }
        const keys = Object.keys(obj);
        let id = null;
        keys.forEach(function (k) {
            if (id == null && /^(quiz_?id|paper_?id)$/i.test(k)) {
                const v = obj[k];
                if (v != null && /^\d+$/.test(String(v))) id = String(v);
            }
        });
        if (id) {
            let title = '';
            keys.forEach(function (k) {
                if (!title && /quiz_?name|paper_?name|exam_?name|title|name/i.test(k) && typeof obj[k] === 'string') title = obj[k];
            });
            out.push({ id: id, title: title });
        }
        keys.forEach(function (k) {
            const v = obj[k];
            if (v && typeof v === 'object') walkJsonForQuiz(v, out, depth + 1, seen);
        });
    }

    function scanWindowForQuizzes() {
        const out = [];
        const seen = new Set();
        const keys = [];
        try { keys = Object.keys(W); } catch (e) { keys = []; }
        keys.forEach(function (k) {
            if (!/quiz|paper/i.test(k)) return;
            try {
                const v = W[k];
                if (v && typeof v === 'object') walkJsonForQuiz(v, out, 0, seen);
            } catch (e) { }
        });
        out.forEach(function (q) { q.source = 'window'; });
        return out;
    }

    function scanCapturedNetForQuizzes() {
        const out = [];
        netRecords.forEach(function (rec) {
            // 放宽 URL 限制：不同学校/版本的测验列表接口路径差异很大，只要响应 JSON 里
            // 确实有 quizId/paperId 就收集，后面还会按课程 ID/页面顺序去重。
            if (!/quiz|paper|exam|assignment|homework|test/i.test(rec.url)) return;
            try {
                const data = JSON.parse(rec.body);
                const tmp = [];
                walkJsonForQuiz(data, tmp, 0, new Set());
                tmp.forEach(function (q) { q.source = 'network'; out.push(q); });
            } catch (e) { }
        });
        return out;
    }

    function attrQuizId(el) {
        const nodes = [el].concat($$('[data-quiz-id],[data-quizid],[quiz_id],[quizid],[data-paper-id],[chapter_id],[data-chapter-id],[chapterId],a[href*="/quiz/"]', el));
        for (let n = 0; n < nodes.length; n++) {
            const node = nodes[n];
            if (!node || !node.getAttribute) continue;
            const attrs = ['data-quiz-id', 'data-quizid', 'quiz_id', 'quizid', 'data-paper-id', 'chapter_id', 'data-chapter-id', 'chapterId'];
            for (let a = 0; a < attrs.length; a++) {
                const v = node.getAttribute(attrs[a]);
                if (v && /^\d{2,}$/.test(v)) return v;
            }
            const href = node.getAttribute('href') || '';
            const m = href.match(/\/quiz\/(\d+)/);
            if (m) return m[1];
        }
        const idAttr = el.getAttribute('id') || '';
        const m2 = String(idAttr).match(/(?:quiz|paper)[_-]?(\d+)/i);
        return m2 ? m2[1] : '';
    }

    function scanDomForQuizzes() {
        const out = [];
        const items = $$('.quiz-item');
        items.forEach(function (el, i) {
            const id = attrQuizId(el);
            const a = $('a[href]', el);
            let url = a ? a.href : '';
            if (/\/submission\//i.test(url)) url = '';
            const title = quizItemTitle(el) || textOf(el).split(' ').slice(0, 4).join(' ');
            const statusText = textOf(el);
            const available = !!itemStartButton(el);
            out.push({ id: id, title: title, index: i, statusText: statusText, source: 'dom', url: url, available: available });
        });
        // 页面里所有指向测验/考试/作业的链接（课程页的“测验”标签、目录、卡片都算）
        $$('a[href]').forEach(function (a) {
            const href = a.href || '';
            if (/\/submission\//i.test(href)) return;
            const m = href.match(/\/(quiz|exam|assignment)\/(\d+)/i);
            if (m) out.push({ id: m[2], title: textOf(a), source: 'href', url: href });
        });
        // HTML 里的 URL 特征：只在前面的 DOM 扫描完全没结果时兜底
        if (!out.length) {
            try {
                const html = document.documentElement.innerHTML;
                const re = /\/class\/(\d+)\/(quiz|exam|assignment)\/(\d+)/gi;
                let m;
                while ((m = re.exec(html))) {
                    out.push({
                        id: m[3],
                        title: '',
                        source: 'html',
                        url: originOf() + '/class/' + m[1] + '/' + m[2] + '/' + m[3]
                    });
                }
            } catch (e) { }
        }
        return out;
    }

    function discoverQuizzes() {
        let all = [];
        try { all = all.concat(scanWindowForQuizzes()); } catch (e) { }
        try { all = all.concat(scanCapturedNetForQuizzes()); } catch (e) { }
        try { all = all.concat(scanDomForQuizzes()); } catch (e) { }
        const map = new Map();
        all.forEach(function (q) {
            if (!q || !q.id || !/^\d+$/.test(String(q.id))) return;
            const id = String(q.id);
            if (!map.has(id)) map.set(id, { id: id, title: q.title || '', statusText: q.statusText || '', source: q.source || '', url: q.url || '', available: q.available });
            else {
                const old = map.get(id);
                if (!old.title && q.title) old.title = q.title;
                if (!old.statusText && q.statusText) old.statusText = q.statusText;
                if (!old.url && q.url) old.url = q.url;
                if (q.available === false) old.available = false;
                else if (q.available === true && old.available === undefined) old.available = true;
            }
        });
        // 只保留看起来像测验的（ID 一般 >= 3 位）
        return Array.from(map.values()).filter(function (q) { return q.id.length >= 3; });
    }

    function quizIsDoneByText(txt) {
        const t = String(txt || '');
        // 注意：列表项里固定会显示“未开始/已开始/已截止”和“有效提交次数1，已提交0次”，
        // 所以不能看到“已提交”两个字就判定完成了，必须解析数字/成绩。
        if (/已交卷/.test(t)) return true;
        const submitted = t.match(/已提交\s*([0-9]+)\s*次/);
        if (submitted && Number(submitted[1]) > 0) return true;
        if (/有效得分\s*[:：]?\s*[0-9]+(?:\.[0-9]+)?/.test(t)) return true;
        if (/已通过|已完成考试|已提交试卷/.test(t)) return true;
        return false;
    }

    function buildQuizQueue(classId, found) {
        const origin = originOf();
        return found.map(function (q) {
            let url = q.url || '';
            if (!url) url = origin + '/class/' + classId + '/quiz/' + q.id;
            return {
                id: String(q.id),
                title: q.title || ('测验 ' + q.id),
                statusText: q.statusText || '',
                available: q.available,
                url: url
            };
        }).filter(function (q) { return /^https?:/i.test(q.url) && !/\/submission\//i.test(q.url); });
    }

    function mergeQuizQueues(a, b) {
        const map = new Map();
        (a || []).concat(b || []).forEach(function (q) {
            if (!q || !q.id || !q.url) return;
            if (!map.has(String(q.id))) map.set(String(q.id), q);
        });
        return Array.from(map.values());
    }

    function filterUsableQuizQueue(st, queue) {
        return (queue || []).filter(function (q) {
            if (!q || !q.id || !q.url) return false;
            if (/\/submission\//i.test(q.url)) return false;
            if (q.available === false) return false;
            if (st && st.doneQuizIds.indexOf(String(q.id)) >= 0) return false;
            return !quizIsDoneByText(q.statusText || q.title || '');
        });
    }

    // 从课程页/当前页的链接里直接收集测验队列（不依赖 /quiz 列表页能不能打开）
    function collectPageQuizQueue(st) {
        if (!st) return [];
        try {
            const found = scanDomForQuizzes().filter(function (q) { return q && q.id; });
            if (!found.length) return [];
            return filterUsableQuizQueue(st, buildQuizQueue(st.classId, found));
        } catch (e) { return []; }
    }

    function findQuizListUrl() {
        try {
            const anchors = $$('a[href]');
            for (let i = 0; i < anchors.length; i++) {
                const a = anchors[i];
                let url = '';
                try { url = new URL(a.getAttribute('href'), location.href).href; } catch (e) { url = a.href || ''; }
                if (!/^https?:/i.test(url)) continue;
                let pathname = '';
                try { pathname = new URL(url).pathname.replace(/\/+$/, ''); } catch (e) { }
                if (/^\/class\/\d+\/(quiz|exam|assignment)$/i.test(pathname)) return url;
            }
            // 文本是「测验/考试/作业」的标签，也接受（可能带数量，如 测验(5)）
            for (let i = 0; i < anchors.length; i++) {
                const t = textOf(anchors[i]);
                if (/^(测验|测验列表|考试|作业|我的测验|课程测验)(\s*[\(（]\d+[\)）])?$/.test(t)) {
                    try { return new URL(anchors[i].getAttribute('href'), location.href).href; } catch (e) { }
                }
            }
        } catch (e) { }
        return '';
    }

    function clickQuizTab() {
        const candidates = $$('a,button,li,div,span').filter(visible);
        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            const t = textOf(el);
            if (!/^(测验|测验列表|考试|作业|我的测验|课程测验)(\s*[\(（]\d+[\)）])?$/.test(t)) continue;
            if (el.tagName === 'A' || el.tagName === 'BUTTON' || el.tagName === 'LI') {
                try { clickDeepest(el); } catch (e) { }
                return true;
            }
        }
        return false;
    }

    const QUIZ_START_TEXT = /^(开始答题|继续答题|开始测验|进入答题|参加考试|开始考试|继续学习|开始学习|去做测验|去答题)$/;

    function quizItemTitle(el) {
        if (!el) return '';
        let t = textOf($('.quiz-chapter-title,.quiz-title,.quiz-name', el));
        if (t) return t;
        // 有的版本把“1.2节测验”标题放在 quiz-item 外面的兄弟/父容器里
        let p = el;
        for (let depth = 0; depth < 4 && p; depth++) {
            const prev = p.previousElementSibling;
            if (prev) {
                const pt = textOf($('.quiz-chapter-title', prev)) || textOf(prev);
                if (pt && pt.length <= 40 && !/未开始|已开始|已截止|提交开始|提交截止/.test(pt)) return pt;
            }
            p = p.parentElement;
            if (p) {
                const pt = textOf($('.quiz-chapter-title', p));
                if (pt && pt.length <= 40 && !/未开始|已开始|已截止|提交开始|提交截止/.test(pt)) return pt;
            }
        }
        return '';
    }

    function itemStartButton(el) {
        if (!el || !el.querySelectorAll) return null;
        const nodes = $$('a,button,i,span', el);
        for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            const t = textOf(node);
            if (!QUIZ_START_TEXT.test(t)) continue;
            if (/(^|\s)disable(\s|$)/i.test(String(node.className || ''))) continue;
            if (!visible(node)) continue;
            return node;
        }
        return null;
    }

    function quizItemsWithStart() {
        return $$('.quiz-item').filter(visible).filter(function (el) { return !!itemStartButton(el); });
    }

    function findQuizStartCandidates() {
        // 站点的「开始测验」按钮是 <i class="gxb-btn-pri ...">，不是 a/button，
        // 所以这里必须把所有可点元素都扫一遍。
        const list = $$('a,button,i,span,div[class*="btn"]').filter(visible);
        const out = [];
        list.forEach(function (el) {
            const t = textOf(el);
            if (!QUIZ_START_TEXT.test(t)) return;
            if (/(^|\s)disable(\s|$)/i.test(String(el.className || ''))) return;
            // 有同样文字的子孙时，优先选最内层
            let hasMatchingChild = false;
            try {
                $$('a,button,i,span', el).some(function (child) {
                    if (QUIZ_START_TEXT.test(textOf(child))) { hasMatchingChild = true; return true; }
                    return false;
                });
            } catch (e) { }
            if (hasMatchingChild) return;
            if (out.indexOf(el) < 0) out.push(el);
        });
        return out;
    }

    function clickQuizCandidate(index) {
        const list = findQuizStartCandidates();
        const el = list[index];
        if (!el) return false;
        try { el.scrollIntoView({ block: 'center' }); } catch (e) { }
        const before = location.href;
        clickDeepest(el);
        setTimeout(function () {
            if (location.href !== before) return;
            try { el.click(); } catch (e) { }
            setTimeout(function () {
                if (location.href !== before) return;
                const dialogs = $$('[class*="dialog"],[class*="confirm"],[class*="pop"],[class*="modal"]').filter(visible);
                for (let d = 0; d < dialogs.length; d++) {
                    const btn = $$('i,a,button,div,span', dialogs[d]).find(function (b) {
                        return visible(b) && /^(开始|开始答题|继续|确定|确认|好的)$/.test(textOf(b));
                    });
                    if (btn) { try { btn.click(); } catch (e) { } return; }
                }
            }, 1500);
        }, 1500);
        return true;
    }

    function clickQuizElement(el) {
        if (!el) return false;
        try { el.scrollIntoView({ block: 'center' }); } catch (e) { }
        const target = itemStartButton(el) || el;
        const before = location.href;
        try { target.click(); } catch (e) { }
        setTimeout(function () {
            if (location.href !== before) return;
            try { el.click(); } catch (e) { }
            setTimeout(function () {
                if (location.href !== before) return;
                // 有些列表项点了会先弹一个「开始答题」确认框
                const dialogs = $$('[class*="dialog"],[class*="confirm"],[class*="pop"],[class*="modal"]').filter(visible);
                for (let d = 0; d < dialogs.length; d++) {
                    const btn = $$('i,a,button,div,span', dialogs[d]).find(function (b) {
                        return visible(b) && /^(开始|开始答题|继续|确定|确认|好的)$/.test(textOf(b));
                    });
                    if (btn) { try { btn.click(); } catch (e) { } return; }
                }
            }, 1500);
        }, 1500);
        return true;
    }

    function clickQuizItem(index) {
        const items = quizItemsWithStart();
        if (!items.length) return clickQuizCandidate(index);
        return clickQuizElement(items[index]);
    }

    async function handleQuizListPage() {
        const st = activeState();
        if (!st) return;
        if (st.phase !== 'quizList' && !st.quizIndexMode) return;
        if (!runAlive(st)) return;
        setStatus('🔎 正在读取测验列表…');

        let domItemCount = $$('.quiz-item').length;
        let quizLinkCount = $$('a[href]').filter(function (a) {
            return /\/(quiz|exam|assignment)\/\d+/i.test(a.href || '');
        }).length;
        let startButtons = findQuizStartCandidates();
        // 完全没有任何测验元素时，多半是这门课没有测验；等待 8 秒足够，
        // 有元素但还在渲染时再等满 12 秒。
        const maxTries = (domItemCount === 0 && quizLinkCount === 0 && startButtons.length === 0) ? 16 : 24;
        let found = [];
        for (let i = 0; i < maxTries; i++) {
            found = discoverQuizzes();
            if (found.length) break;
            await sleep(500);
        }
        // 页面可能是慢渲染，等完后再统计一次
        domItemCount = $$('.quiz-item').length;
        quizLinkCount = $$('a[href]').filter(function (a) {
            return /\/(quiz|exam|assignment)\/\d+/i.test(a.href || '');
        }).length;
        startButtons = findQuizStartCandidates();
        logLine('测验页诊断：' + location.href + ' | .quiz-item=' + domItemCount +
            ' | 测验链接=' + quizLinkCount + ' | 答题按钮=' + startButtons.length +
            ' | 已发现=' + found.length + ' | 课程页队列=' + (st.quizQueue ? st.quizQueue.length : 0));
        if (found.length) {
            logLine('发现条目示例：' + found.slice(0, 5).map(function (q) {
                return q.id + ':' + String(q.title || '').slice(0, 18) + ':' + String(q.statusText || '').replace(/\s+/g, '').slice(0, 24);
            }).join(' | '));
        }

        // 列表页发现 + 课程页链接 + 之前保存的队列，合并后按完成状态过滤
        let usable = filterUsableQuizQueue(st, mergeQuizQueues(buildQuizQueue(st.classId, found), st.quizQueue));
        const pageQueue = collectPageQuizQueue(st);
        if (pageQueue.length) usable = mergeQuizQueues(usable, pageQueue);

        if (usable.length) {
            logLine('待处理测验 ' + usable.length + ' 套');
            st.quizIndexMode = false;
            st.quizQueue = usable;
            st.quizCursor = 0;
            saveState(st);
            if (!runAlive(st)) { setStatus('任务已停止', 'warn'); return; }
            st.phase = 'quiz';
            saveState(st);
            setStatus('➡️ 打开第 1 套测验：' + (usable[0].title || usable[0].id));
            location.href = usable[0].url;
            return;
        }

        // 发现了测验但都已提交/已完成
        if (found.length && buildQuizQueue(st.classId, found).every(function (q) {
            return quizIsDoneByText(q.statusText || q.title);
        })) {
            setStatus('ℹ️ 发现的测验都已完成，继续讨论任务');
            startTopicsPhase();
            return;
        }

        // 有列表项但解析不出 ID：逐项点击模式（只点仍然可以开始的项）
        const allItems = $$('.quiz-item').filter(visible);
        const itemCandidates = [];
        allItems.forEach(function (el, i) {
            if (itemStartButton(el)) itemCandidates.push({ el: el, index: i });
        });
        if (itemCandidates.length) {
            const titles = itemCandidates.map(function (c) { return quizItemTitle(c.el); });
            const uniqueTitles = titles.every(Boolean) && new Set(titles).size === titles.length;
            let pick = null;
            let pickKey = '';
            for (let i = 0; i < itemCandidates.length; i++) {
                const key = uniqueTitles ? titles[i] : ('item-index-' + itemCandidates[i].index);
                if (st.doneQuizTitles.indexOf(key) < 0) { pick = itemCandidates[i]; pickKey = key; break; }
            }
            if (!pick) {
                setStatus('ℹ️ 列表里可开始的测验都已处理，继续讨论任务');
                startTopicsPhase();
                return;
            }
            logLine('改为「列表逐项点击」模式（第 ' + (pick.index + 1) + ' 项/' + allItems.length + '：' + (pickKey || '') + '）');
            st.quizIndexMode = true;
            st.quizIndexKind = 'item';
            st.quizListUrl = location.href;
            st.quizListCount = itemCandidates.length;
            st.quizListIndex = pick.index;
            st.quizPendingTitle = pickKey;
            saveState(st);
            if (!runAlive(st)) { setStatus('任务已停止', 'warn'); return; }
            st.phase = 'quiz';
            saveState(st);
            clickQuizElement(pick.el);
            return;
        }

        // 没有 .quiz-item，但有「开始答题」之类的按钮：同样逐项点击
        if (startButtons.length) {
            logLine('未找到 .quiz-item，改用「答题按钮逐项点击」模式（共 ' + startButtons.length + ' 项）');
            st.quizIndexMode = true;
            st.quizIndexKind = 'button';
            st.quizListUrl = location.href;
            st.quizListCount = startButtons.length;
            st.quizListIndex = Math.max(0, Number(st.quizListIndex) || 0);
            saveState(st);
            if (st.quizListIndex >= st.quizListCount) { startTopicsPhase(); return; }
            if (!runAlive(st)) { setStatus('任务已停止', 'warn'); return; }
            st.phase = 'quiz';
            saveState(st);
            clickQuizCandidate(st.quizListIndex);
            return;
        }

        // 可能在“课程/测验”标签页里，先点一下「测验」标签再重试一次
        if (!st.quizTabClicked) {
            st.quizTabClicked = true;
            saveState(st);
            if (clickQuizTab()) {
                setStatus('🔄 正在切换到「测验」标签…');
                setTimeout(function () {
                    try { handleQuizListPage(); } catch (e) { console.error(TAG, e); }
                }, 2500);
                return;
            }
        }

        // 没有测验的课程：默认自动跳过，不再停在测验页等用户点按钮
        if (cfg.skipEmptyPhases) {
            logLine('未发现任何可开始的测验，自动跳过测验阶段');
            setStatus('ℹ️ 本课程没有测验，自动进入讨论');
            toast('本课程没有测验，已自动跳过');
            startTopicsPhase();
            return;
        }

        // 关闭「空阶段自动跳过」时，才把控制权交给用户
        setStatus('⚠️ 没识别到测验列表/链接，已暂停', 'warn');
        showActionBar('没在当前页识别到测验列表。可能测验入口在别的标签页，或页面结构变了。', [
            { label: '重试识别', onClick: function () { handleQuizListPage(); } },
            { label: '打开测验列表', style: 'gray', onClick: function () { location.href = st.quizListUrl || (originOf() + '/class/' + st.classId + '/quiz'); } },
            { label: '跳过测验，继续讨论', style: 'gray', onClick: function () { startTopicsPhase(); } },
            { label: '停止', style: 'red', onClick: stopAll }
        ]);
    }

    /* ========================================================================
     * 12. 讨论题：AI 生成 + UEditor 填入 + 发布
     * ===================================================================== */
    function getTopicQuestion() {
        const titleEl = $('.topic-title, .topic-name, .topic-subject-title, .chapter-title');
        const contentEl = $('.topic-content, .topic-subject-container, .topic-subject, .topic-detail');
        let title = textOf(titleEl);
        let content = contentEl ? String(contentEl.innerText || '').trim() : '';
        // 去掉常见的“回复/浏览”等噪声
        content = content.replace(/\n{3,}/g, '\n\n').trim();
        if (!content && title) content = title;
        if (!content) content = textOf($('.topic-reply-container'));
        if (!content) {
            // 最后兜底：页面标题 + 第一个正文段落，避免完全读不到题目
            const h1 = textOf($('h1, .chapter-title, .title'));
            if (h1 && h1.length > 4) content = h1;
        }
        return { title: title, content: content };
    }

    function topicAlreadyReplied() {
        const edit = $('i.post-submit-edit, .post-submit-edit');
        if (visible(edit)) return true;
        return false;
    }

    function getUEditor() {
        try {
            const UE = W.UE || window.UE;
            if (!UE) return null;
            const insts = [];
            if (UE.instants) {
                const keys = Object.keys(UE.instants);
                for (let i = 0; i < keys.length; i++) {
                    const inst = UE.instants[keys[i]];
                    if (inst && typeof inst.setContent === 'function') insts.push(inst);
                }
            }
            if (typeof UE.getEditor === 'function') {
                try {
                    const inst = UE.getEditor('ueditor');
                    if (inst && typeof inst.setContent === 'function' && insts.indexOf(inst) < 0) insts.push(inst);
                } catch (e) { }
            }
            if (!insts.length) return null;
            // 优先可见的、位于讨论回复区的编辑器
            const visibleOne = insts.find(function (inst) {
                try {
                    const el = (inst.container && inst.container[0]) || inst.iframe || null;
                    if (!el) return false;
                    if (el.closest && el.closest('.topic-reply-container')) return true;
                    return visible(el);
                } catch (e) { return false; }
            });
            return visibleOne || insts[0];
        } catch (e) { }
        return null;
    }

    function textToHtml(text) {
        return String(text || '').split(/\n+/).map(function (s) { return s.trim(); })
            .filter(Boolean).map(function (s) { return '<p>' + escapeHtml(s) + '</p>'; }).join('');
    }

    async function ensureReplyEditorOpen() {
        const hasEditor = function () {
            return !!(getUEditor() || $('iframe[id^="ueditor_"]'));
        };
        if (hasEditor()) return true;
        const btn = $('i.post-submit, .post-submit');
        if (btn && visible(btn)) {
            btn.click();
            for (let i = 0; i < 10; i++) {
                await sleep(500);
                if (hasEditor()) return true;
            }
        }
        return hasEditor();
    }

    function setEditorContent(html) {
        const ue = getUEditor();
        if (ue) {
            try {
                ue.setContent(html, false);
                try { ue.fireEvent('contentchange'); } catch (e) { }
                try { ue.fireEvent('contentChange'); } catch (e) { }
                try { ue.sync(); } catch (e) { }
                return true;
            } catch (e) { }
        }
        const iframe = $('iframe[id^="ueditor_"]');
        if (iframe) {
            try {
                const doc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
                if (doc && doc.body) {
                    doc.body.innerHTML = html;
                    doc.body.dispatchEvent(new Event('input', { bubbles: true }));
                    return true;
                }
            } catch (e) { }
        }
        const ce = $('[contenteditable="true"]');
        if (ce && visible(ce)) {
            ce.innerHTML = html;
            ce.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
        }
        const ta = $('textarea[name*="content"], textarea');
        if (ta && visible(ta)) {
            ta.value = String(html).replace(/<[^>]+>/g, '\n').trim();
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
        }
        return false;
    }

    function findTopicSubmitButton() {
        const direct = ['.post-submit-update', 'i.post-submit-update', '.post-submit', 'i.post-submit'];
        for (let i = 0; i < direct.length; i++) {
            const els = $$(direct[i]);
            for (let k = 0; k < els.length; k++) {
                const el = els[k];
                if (!visible(el)) continue;
                if (/edit/.test(String(el.className || ''))) continue;
                return el;
            }
        }
        const cands = $$('button,a,i,div[class*="btn"],span[class*="btn"]').filter(visible);
        for (let i = 0; i < cands.length; i++) {
            const t = textOf(cands[i]);
            if (t && t.length <= 8 && /^(回复|发表|发布|提交|确认发布)$/.test(t)) return cands[i];
        }
        return null;
    }

    async function submitTopicReply() {
        const btn = findTopicSubmitButton();
        if (!btn) return { ok: false, why: '找不到「回复/发表」按钮' };
        clickDeepest(btn);
        await sleep(800);
        const sure = findConfirmButton();
        if (sure) { sure.click(); await sleep(600); }
        await sleep(1200);
        return { ok: true };
    }

    let topicBusy = false;

    function buildTopicPrompt(q) {
        const options = [];
        options.push('你是一名正在完成高校邦在线课程专题讨论的中国大学生。');
        options.push('请根据老师给出的讨论题目，写一段可以直接提交到讨论区的中文回复。');
        options.push('要求：');
        options.push('1. 约 ' + (cfg.topicWords || 450) + ' 字，分 3~4 段，每段先亮明观点再展开；');
        options.push('2. 语言自然、像学生自己写的，不要堆砌口号和空话；');
        options.push('3. 紧扣题目，结合课程内容与大学生活，但不要编造具体人名、单位、数据、事件；');
        options.push('4. 不要出现“AI/人工智能助手/作为一个AI”等字样；');
        options.push('5. 纯文本，不要 Markdown、不要 #、不要项目符号；');
        options.push('6. 只输出正文，不要复述题目，不要解释。');
        if (cfg.topicExtraPrompt) options.push('老师/额外要求：' + cfg.topicExtraPrompt);
        const user = '讨论题目：\n' + q.content;
        return [
            { role: 'system', content: options.join('\n') },
            { role: 'user', content: user }
        ];
    }

    async function generateTopicReply(q) {
        const messages = buildTopicPrompt(q);
        const txt = await aiChatRetry(messages, {
            temperature: Number(cfg.temperature),
            maxTokens: Math.max(1200, Math.round((cfg.topicWords || 450) * 2.2))
        }, 2);
        const clean = cleanAIText(txt);
        if (!clean || clean.length < 60) throw new Error('AI 生成内容过短或为空');
        return clean;
    }

    async function handleTopicPage(adHoc) {
        if (topicBusy) return;
        const st = activeState();
        if (!st && !adHoc) return;
        if (st && !adHoc && st.phase !== 'topics') {
            setStatus('当前不在讨论阶段，未自动处理（可点「AI答本页讨论」）');
            return;
        }
        topicBusy = true;
        clearManualTimer();
        hideActionBar();
        hidePreview();
        try {
            setStatus('💬 正在读取讨论页面…');
            const ready = await waitFor(function () {
                return topicAlreadyReplied() || getTopicQuestion().content || $('i.post-submit');
            }, 25000, 400);
            if (!ready) {
                setStatus('⚠️ 讨论页面加载超时', 'warn');
                showActionBar('讨论页面加载超时，可能网络慢或页面结构变化。', [
                    { label: '重试本页', onClick: function () { handleTopicPage(adHoc); } },
                    { label: '跳过', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }
            if (topicAlreadyReplied()) {
                setStatus('✅ 本讨论此前已回复，跳过');
                if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); }
                return;
            }
            if (!cfg.apiKey) {
                setStatus('⚠️ 未配置大模型 API Key，无法自动生成讨论答案', 'warn');
                showActionBar('未配置大模型 API Key，无法生成讨论内容。请点「设置」填写后再试。', [
                    { label: '去设置', style: '', onClick: showSettings },
                    { label: '跳过', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }
            const q = getTopicQuestion();
            if (!q.content) {
                setStatus('⚠️ 没读到讨论题目内容', 'warn');
                showActionBar('没读到讨论题目内容，无法生成回复。可刷新后重试，或跳过本讨论。', [
                    { label: '重试本页', onClick: function () { handleTopicPage(adHoc); } },
                    { label: '跳过', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }
            if (!adHoc && !runAlive(st)) { setStatus('已停止，不再生成讨论内容', 'warn'); return; }
            logLine('讨论题目：' + q.content.slice(0, 120).replace(/\n/g, ' '));
            setStatus('🤖 正在生成讨论答案…');
            if (!(await ensureReplyEditorOpen())) {
                setStatus('⚠️ 没找到讨论回复编辑器', 'warn');
                showActionBar('没找到讨论回复编辑器，可能要先点一下「回复」。', [
                    { label: '重试本页', onClick: function () { handleTopicPage(adHoc); } },
                    { label: '跳过', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }
            let text = '';
            try {
                text = await generateTopicReply(q);
            } catch (e) {
                setStatus('❌ AI 生成失败：' + (e.message || e), 'err');
                showActionBar('AI 生成失败：' + (e.message || e), [
                    { label: '重试', onClick: function () { handleTopicPage(adHoc); } },
                    { label: '跳过', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }
            logLine('AI 生成完成：' + text.length + ' 字');
            const html = textToHtml(text);
            let writeOk = false;
            for (let attempt = 0; attempt < 3 && !writeOk; attempt++) {
                writeOk = setEditorContent(html);
                if (!writeOk) await sleep(500);
            }
            if (!writeOk) {
                setStatus('⚠️ 写入编辑器失败，请手动粘贴', 'warn');
                showActionBar('写入编辑器失败，已把内容打印到控制台（F12 查看），请手动粘贴。', [
                    { label: '跳过', style: 'gray', onClick: function () { if (st) advanceTopic(st); } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                console.log(TAG, '讨论正文：\n' + text);
                return;
            }
            setStatus('✅ 已写入编辑器（' + text.length + ' 字）');
            if (!adHoc && !runAlive(st)) { setStatus('已停止，不自动发布讨论', 'warn'); return; }
            if (cfg.autoSubmitTopic) {
                const r = await submitTopicReply();
                if (!r.ok) {
                    setStatus('⚠️ ' + r.why, 'warn');
                    showActionBar(r.why + '，内容已填好，请手动发布。', [
                        { label: '我已发布/下一个', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                        { label: '停止', style: 'red', onClick: stopAll }
                    ]);
                    return;
                }
                const ok = await waitFor(function () { return topicAlreadyReplied(); }, 10000, 500);
                if (!ok) {
                    setStatus('⚠️ 未确认讨论发布成功，请手动检查', 'warn');
                    showActionBar('没检测到「已回复」状态，发布可能没成功。请手动点一次发布，或点「我已发布/下一个」。', [
                        { label: '我已发布/下一个', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                        { label: '停止', style: 'red', onClick: stopAll }
                    ]);
                    return;
                }
                toast('✅ 讨论已发布');
                if (st) {
                    markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId));
                    await sleep(1200);
                    advanceTopic(st);
                } else {
                    hideActionBar();
                }
            } else {
                showActionBar(adHoc
                    ? '✅ 讨论内容已填好，请检查后手动点「回复/发布」。'
                    : '✅ 讨论内容已填好，请检查后手动点「回复/发布」。发布后脚本会自动继续。', [
                    { label: '我已发布/下一个', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                waitManualTopicSubmit(st, adHoc);
            }
        } catch (e) {
            console.error(TAG, e);
            setStatus('❌ 讨论处理异常：' + (e.message || e), 'err');
        } finally {
            topicBusy = false;
        }
    }

    function waitManualTopicSubmit(st, adHoc) {
        clearManualTimer();
        const start = Date.now();
        manualTimer = setInterval(function () {
            if (Date.now() - start > 20 * 60 * 1000) {
                clearManualTimer();
                setStatus('⚠️ 手动发布等待超时，可点「我已发布/下一个」继续', 'warn');
                showActionBar('等待手动发布超时。请确认是否已发布，然后点「我已发布/下一个」。', [
                    { label: '我已发布/下一个', style: 'gray', onClick: function () { if (st) { markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId)); advanceTopic(st); } } },
                    { label: '继续等待', onClick: function () { waitManualTopicSubmit(st, adHoc); } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
                return;
            }
            if (!adHoc && (!st || !runAlive(st))) { clearManualTimer(); return; }
            if (topicAlreadyReplied()) {
                clearManualTimer();
                hideActionBar();
                toast('✅ 检测到讨论已发布');
                if (!adHoc && st) {
                    if (!runAlive(st)) return;
                    markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId));
                    setTimeout(function () { advanceTopic(st); }, 800);
                }
            }
        }, 1000);
    }

    function startTopicsPhase() {
        const st = activeState();
        if (!st) return;
        if (!runAlive(st)) { setStatus('任务已停止，不再处理讨论', 'warn'); return; }
        if (!cfg.autoTopic) {
            logLine('讨论阶段已按设置跳过');
            finishAll('全部任务完成');
            return;
        }
        if (!st.topicQueue.length) {
            logLine('本课程没有讨论任务，自动跳过');
            setStatus('ℹ️ 本课程没有讨论任务，全部完成');
            finishAll('全部任务完成');
            return;
        }
        st.phase = 'topics';
        st.topicCursor = Number(st.topicCursor) || 0;
        for (let guard = 0; guard < 500; guard++) {
            if (st.topicCursor >= st.topicQueue.length) break;
            const t = st.topicQueue[st.topicCursor];
            if (!t || st.doneTopicIds.indexOf(String(t.chapterId)) >= 0) { st.topicCursor++; continue; }
            if (!t.url) { st.topicCursor++; continue; }
            saveState(st);
            setStatus('➡️ 打开讨论：' + (t.title || t.chapterId));
            location.href = t.url;
            return;
        }
        finishAll('处理完成');
    }

    function markPageDone(st, id) {
        if (!st) return;
        const key = String(id || '');
        if (key && st.donePageIds.indexOf(key) < 0) st.donePageIds.push(key);
        saveState(st);
    }

    // 课件（Courseware）打开页面时由平台自己的 JS 上报学习记录；逐页访问即可完成，
    // 和视频接口上报区别开，单独做一个 pages 阶段。
    async function handlePageChapter(st) {
        if (!st) return;
        const items = st.pageQueue || [];
        let idx = -1;
        const currentChapter = detectChapterId();
        if (currentChapter) {
            idx = items.findIndex(function (p) { return String(p.chapterId) === String(currentChapter); });
        }
        if (idx < 0) idx = Number(st.pageCursor) || 0;
        const item = items[idx] || null;
        if (!item) { proceedAfterPages(st); return; }
        setStatus('📄 正在完成课件：' + (item.title || item.chapterId));
        await waitFor(function () {
            const c = $('.chapter-content');
            return !!(c && (c.innerText || '').trim().length > 20);
        }, 15000, 400);
        await sleep(3000); // 等平台把 CourseWareLearn 学习记录上报完
        if (!runAlive(st)) return;
        markPageDone(st, item.chapterId);
        st.pageCursor = idx + 1;
        saveState(st);
        if (st.pageCursor < st.pageQueue.length) {
            const next = st.pageQueue[st.pageCursor];
            if (next && next.url) { location.href = next.url; return; }
        }
        proceedAfterPages(st);
    }

    function proceedAfterPages(st) {
        if (!st || !runAlive(st)) return;
        if (!cfg.autoQuiz) { startTopicsPhase(); return; }
        if (st.quizQueue && st.quizQueue.length) {
            st.phase = 'quiz';
            st.quizCursor = 0;
            saveState(st);
            setStatus('➡️ 课件完成，开始测验');
            location.href = st.quizQueue[0].url;
            return;
        }
        st.phase = 'quizList';
        saveState(st);
        setStatus('➡️ 课件完成，打开测验列表');
        location.href = st.quizListUrl || (originOf() + '/class/' + st.classId + '/quiz');
    }

    function advanceTopic(st) {
        if (!st) return;
        if (!runAlive(st)) { setStatus('任务已停止', 'warn'); return; }
        st.topicCursor = Number(st.topicCursor) || 0;
        st.topicCursor++;
        saveState(st);
        if (st.mode === 'topicOnly') { finishAll('讨论已完成'); return; }
        startTopicsPhase();
    }

    /* ========================================================================
     * 13. 总流程
     * ===================================================================== */
    function buildTopicQueueFromRecords(records) {
        const origin = originOf();
        const classId = detectClassId();
        const out = [];
        records.forEach(function (rec) {
            if (!isTopic(rec)) return;
            let url = chapterUrl(rec);
            if (!url && rec.unitId) url = origin + '/class/' + classId + '/unit/' + rec.unitId + '/chapter/' + rec.chapterId;
            if (!url) return;
            out.push({ chapterId: rec.chapterId, unitId: rec.unitId || '', title: rec.title || ('讨论 ' + rec.chapterId), url: url });
        });
        return out;
    }

    function buildPageQueueFromRecords(records) {
        const out = [];
        records.forEach(function (rec) {
            if (!isCourseware(rec)) return;
            const url = chapterUrl(rec);
            if (!url) return;
            out.push({ chapterId: rec.chapterId, unitId: rec.unitId || '', title: rec.title || ('课件 ' + rec.chapterId), url: url });
        });
        return out;
    }

    function buildQuizQueueFromRecords(records) {
        const out = [];
        records.forEach(function (rec) {
            if (!isQuizLike(rec)) return;
            // 不拿 chapterId 猜 quizId：必须数据里明确带 quizId/paperId 才入队
            if (!rec.quizId) return;
            out.push({
                id: rec.quizId,
                title: rec.title || '',
                url: originOf() + '/class/' + detectClassId() + '/quiz/' + rec.quizId
            });
        });
        return out;
    }

    async function runUnitPhase() {
        const st = activeState();
        if (!st) return;
        if (!runAlive(st)) { setStatus('任务已停止，不再刷课', 'warn'); return; }
        if (st.phase === 'unitWorking') {
            // 上次执行到一半刷新了，重新来一遍（进度上报是幂等的）
        }
        st.phase = 'unitWorking';
        saveState(st);
        ensurePanel();
        setStatus('📚 正在读取课程目录…');
        let records = collectChapterRecords();
        if (!records.length) {
            // 再等等（Vue 目录可能还没渲染完）
            await waitFor(function () { records = collectChapterRecords(); return records.length > 0; }, 15000, 500);
        }
        if (!records.length) {
            setStatus('❌ 未识别到课程章节。请确认已进入课程目录/章节页，并刷新重试。', 'err');
            st.phase = 'unitFailed';
            saveState(st);
            showActionBar('未识别到课程章节，可能页面结构变化或目录还没加载完。', [
                { label: '重试', onClick: function () { st.phase = 'unit'; saveState(st); runUnitPhase(); } },
                { label: '打开课程目录', onClick: function () { location.href = originOf() + '/class/' + st.classId + '/unit'; } },
                { label: '停止', style: 'red', onClick: stopAll }
            ]);
            return;
        }
        logLine('识别到章节 ' + records.length + ' 个');
        const classId = st.classId || detectClassId();
        if (!classId) {
            setStatus('❌ 无法识别课程 ID，已停止', 'err');
            st.active = false;
            st.phase = 'unitFailed';
            saveState(st);
            return;
        }
        const videos = records.filter(isVideo);
        const pages = records.filter(isPage);
        const ppts = records.filter(isPpt);
        logLine('Video ' + videos.length + ' 个，图文 ' + pages.length + ' 个，PPT ' + ppts.length + ' 个，讨论 ' + records.filter(isTopic).length + ' 个，测验类 ' + records.filter(isQuizLike).length + ' 个');

        let vres = { ok: 0, fail: 0, total: 0 };
        if (cfg.autoVideo) vres = await reportVideos(classId, videos);
        if (cfg.autoPage) await reportPages(classId, pages);
        if (cfg.autoPage) await reportPpts(classId, ppts);
        logLine('视频进度上报完成：成功 ' + vres.ok + '，失败 ' + vres.fail);

        // 用户在刷视频期间点了停止/重置：不要再用旧快照写回状态
        if (!runAlive(st)) { setStatus('任务已停止，进度上报已中断', 'warn'); return; }

        st.topicQueue = buildTopicQueueFromRecords(records);
        const guessedQuizQueue = buildQuizQueueFromRecords(records);
        if (guessedQuizQueue.length && !st.quizQueue.length) st.quizQueue = guessedQuizQueue;
        // 课程页/目录里可能直接渲染了测验链接，先收进队列，避免 /quiz 页面打不开就整段跳过
        const pageQuizQueue = collectPageQuizQueue(st);
        if (pageQuizQueue.length) st.quizQueue = mergeQuizQueues(st.quizQueue, pageQuizQueue);
        st.quizListUrl = findQuizListUrl() || (originOf() + '/class/' + classId + '/quiz');
        // 课件（Courseware）需要在页面里打开，平台 JS 才会发 CourseWareLearn 记录
        const coursewares = records.filter(isCourseware);
        st.pageQueue = coursewares.map(function (rec) {
            return { chapterId: rec.chapterId, unitId: rec.unitId || '', title: rec.title || ('课件 ' + rec.chapterId), url: chapterUrl(rec) };
        }).filter(function (p) { return p.url && st.donePageIds.indexOf(String(p.chapterId)) < 0; });
        if (cfg.autoPage && st.mode === 'all' && st.pageQueue.length) {
            st.phase = 'pages';
            st.pageCursor = 0;
            saveState(st);
            logLine('发现课件 ' + st.pageQueue.length + ' 个，逐个打开完成');
            setStatus('📄 开始完成课件（' + st.pageQueue.length + ' 个）…');
            location.href = st.pageQueue[0].url;
            return;
        }
        if (!pageQuizQueue.length) {
            // 很多学校的“测验”是课程页上的一个标签，直接打开 /quiz 可能没有内容；
            // 先试着点一下「测验」标签，把链接收进队列。
            st.phase = 'quizList';
            saveState(st);
            logLine('课程页暂未发现测验链接，尝试点击「测验」标签…');
            if (clickQuizTab()) {
                await sleep(2500);
                const afterTabQueue = collectPageQuizQueue(st);
                if (afterTabQueue.length) {
                    st.quizQueue = mergeQuizQueues(st.quizQueue, afterTabQueue);
                    logLine('点击「测验」标签后发现 ' + afterTabQueue.length + ' 个测验链接');
                }
                const newListUrl = findQuizListUrl();
                if (newListUrl) st.quizListUrl = newListUrl;
            }
        }
        logLine('测验队列共 ' + st.quizQueue.length + ' 套；列表页=' + st.quizListUrl.replace(originOf(), ''));
        st.phase = 'quizList';
        saveState(st);

        if (videos.length && vres.ok === 0 && vres.fail > 0 && cfg.autoVideo) {
            setStatus('❌ 所有视频进度上报都失败了，可能是登录失效或接口变化', 'err');
            st.phase = 'unitFailed';
            saveState(st);
            const videoOnly = st.mode === 'videoOnly';
            showActionBar('所有视频进度上报都失败了。请检查登录状态后重试，或仍然继续后面的任务。', [
                { label: '重试本阶段', onClick: function () { st.phase = 'unit'; saveState(st); runUnitPhase(); } },
                { label: videoOnly ? '结束任务' : '仍然继续', style: 'gray', onClick: function () {
                    if (videoOnly) { finishAll('视频进度上报失败'); return; }
                    st.phase = 'quizList';
                    saveState(st);
                    location.href = st.quizListUrl || (originOf() + '/class/' + st.classId + '/quiz');
                } },
                { label: '停止', style: 'red', onClick: stopAll }
            ]);
            return;
        }

        if (st.mode === 'videoOnly') {
            finishAll('视频/页面进度已提交');
            return;
        }
        if (!cfg.autoQuiz) {
            startTopicsPhase();
            return;
        }
        // 课程页/目录里已经拿到测验链接：直接按链接逐套做，不依赖 /quiz 列表页
        if (st.quizQueue.length) {
            st.phase = 'quiz';
            st.quizCursor = 0;
            saveState(st);
            setStatus('➡️ 已发现 ' + st.quizQueue.length + ' 套测验，直接开始');
            location.href = st.quizQueue[0].url;
            return;
        }
        st.navAttempts = st.navAttempts || { quizList: 0 };
        if ((Number(st.navAttempts.quizList) || 0) >= 2) {
            if (st.quizQueue.length) {
                // 列表页多次打不开，但课程页已经找到了测验链接：直接逐套做
                st.phase = 'quiz';
                st.quizCursor = 0;
                saveState(st);
                setStatus('➡️ 用课程页发现的测验链接继续');
                location.href = st.quizQueue[0].url;
                return;
            }
            if (cfg.skipEmptyPhases) {
                logLine('连续打开测验列表失败，按设置自动跳过测验');
                startTopicsPhase();
                return;
            }
            setStatus('⚠️ 连续两次打开测验列表失败，已暂停等待处理', 'warn');
            showActionBar('连续打开测验列表失败，没识别到测验。可以重试，或跳过测验继续讨论。', [
                { label: '重试打开列表', onClick: function () { st.navAttempts.quizList = 0; saveState(st); location.href = st.quizListUrl || (originOf() + '/class/' + st.classId + '/quiz'); } },
                { label: '跳过测验，继续讨论', style: 'gray', onClick: function () { startTopicsPhase(); } },
                { label: '停止', style: 'red', onClick: stopAll }
            ]);
            return;
        }
        st.navAttempts.quizList = (Number(st.navAttempts.quizList) || 0) + 1;
        saveState(st);
        setStatus('➡️ 视频处理完成，正在打开测验列表…');
        await sleep(800);
        if (!runAlive(st)) return;
        location.href = st.quizListUrl || (originOf() + '/class/' + classId + '/quiz');
    }

    function finishAll(reason) {
        clearManualTimer();
        const st = activeState();
        if (st) {
            st.active = false;
            st.phase = 'done';
            st.manualPending = '';
            saveState(st);
        }
        hideActionBar();
        hidePreview();
        setStatus('🎉 ' + (reason || '全部任务完成'));
        toast('🎉 ' + (reason || '全部任务完成'), 5000);
    }

    async function startAll() {
        ensurePanel();
        const classId = detectClassId();
        if (!classId) {
            toast('请先进入具体课程的学习页面');
            setStatus('❌ 未识别到课程 ID，请先进入课程学习页', 'err');
            return;
        }
        // 每一轮「一键全自动」都会重置本课程的完成记录（已提交的测验/已回复的讨论会在页面上重新识别并跳过）
        const st = newState(classId, 'all');
        saveState(st, true);
        logLines = [];
        if (ui.log) ui.log.innerHTML = '';
        setStatus('🚀 一键全自动启动…');
        logLine('课程 classId=' + classId);
        if (pageKind() === 'unit') {
            runUnitPhase();
        } else {
            setStatus('➡️ 正在打开课程目录…');
            location.href = originOf() + '/class/' + classId + '/unit';
        }
    }

    async function startVideoOnly() {
        ensurePanel();
        const classId = detectClassId();
        if (!classId) { toast('请先进入具体课程的学习页面'); return; }
        const st = newState(classId, 'videoOnly');
        saveState(st, true);
        setStatus('📹 只刷视频/页面…');
        if (pageKind() === 'unit') runUnitPhase();
        else location.href = originOf() + '/class/' + classId + '/unit';
    }

    function stopAll() {
        clearManualTimer();
        const st = activeState();
        if (st) {
            st.active = false;
            st.phase = 'stopped';
            saveState(st);
        }
        hideActionBar();
        hidePreview();
        setStatus('⏹ 已停止。可重新点「一键全自动」继续。');
        toast('已停止');
    }

    function resetProgress() {
        clearManualTimer();
        const classId = detectClassId();
        if (classId) {
            // 写入“已重置”墓碑而不是直接删除，防止旧任务把状态又写回来
            const tomb = {
                classId: classId,
                active: false,
                phase: 'reset',
                runId: 'reset-' + Date.now(),
                startedAt: 0,
                quizQueue: [], quizCursor: 0, topicQueue: [], topicCursor: 0,
                doneQuizIds: [], doneTopicIds: [], quizIndexMode: false
            };
            saveState(tomb, true);
        }
        hideActionBar();
        hidePreview();
        setStatus('🔄 已重置本课程进度。');
        toast('已重置');
    }

    /* ========================================================================
     * 14. 视频内随堂弹题自动作答（不影响测验流程）
     * ===================================================================== */
    function mapVideoQuizAnswer(raw, optCount) {
        const chars = String(raw || '').split('');
        const out = [];
        chars.forEach(function (ch) {
            if (ch === '对') out.push(0);
            else if (ch === '错') out.push(1);
            else if (/[0-9]/.test(ch)) {
                const n = Number(ch);
                const idx = n === 0 ? 0 : n - 1;
                if (idx >= 0 && idx < optCount && out.indexOf(idx) < 0) out.push(idx);
            } else {
                const idx = ch.toUpperCase().charCodeAt(0) - 65;
                if (idx >= 0 && idx < optCount && out.indexOf(idx) < 0) out.push(idx);
            }
        });
        return out;
    }

    let videoQuizBusy = false;
    let videoQuizDoneAt = 0;

    async function answerVideoQuiz() {
        if (videoQuizBusy) return false;
        if (Date.now() - videoQuizDoneAt < 4000) return false;
        const body = $('.gxb-video-quiz-body');
        if (!body) return false;
        const items = $$('.question-item', body);
        if (!items.length) return false;
        const footerSubmit = $('.gxb-video-quiz-footer .gxb-btn_.submit, .gxb-video-quiz-footer .submit');
        if (!footerSubmit || !visible(footerSubmit)) return false;
        videoQuizBusy = true;
        try {
            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                const ansEl = $('.correctAnswer', item);
                if (!ansEl) continue;
                const raw = ansEl.getAttribute('data') || '';
                const icons = $$('.answer-wap .answer i[answer_id]', item);
                const idxs = mapVideoQuizAnswer(raw, icons.length);
                idxs.forEach(function (idx) { if (icons[idx]) icons[idx].click(); });
                if (i !== items.length - 1) {
                    const next = $('.gxb-video-quiz .gxb-icon-next');
                    if (next) next.click();
                    await sleep(300);
                }
            }
            const submit = $('.gxb-video-quiz-footer .gxb-btn_.submit, .gxb-video-quiz-footer .submit');
            if (submit) submit.click();
            await sleep(1000);
            const player = $('.gxb-video-quiz-footer .gxb-btn_.player, .gxb-video-quiz-footer .player');
            if (player) player.click();
            videoQuizDoneAt = Date.now();
            logLine('视频弹题已自动作答');
            return true;
        } finally {
            videoQuizBusy = false;
        }
    }

    function initVideoQuizAuto() {
        if (!cfg.videoQuiz) return;
        if (!/\/chapter\//.test(location.pathname)) return;
        if (!document.body) return;
        let timer = null;
        const tryAnswer = function () {
            if ($('.gxb-video-quiz-body .question-item')) {
                answerVideoQuiz().catch(function (e) { console.warn(TAG, e); });
            }
        };
        const observer = new MutationObserver(function () {
            if (timer) return;
            timer = setTimeout(function () {
                timer = null;
                tryAnswer();
            }, 700);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        setTimeout(tryAnswer, 2000);
    }

    /* ========================================================================
     * 15. 启动 / 自动续跑
     * ===================================================================== */
    function autoRunOnPage() {
        const st = activeState();
        if (!st) return;
        const kind = pageKind();
        setStatus('🔄 检测到未完成任务（' + (st.phase || '') + '），自动继续…');
        logLine('自动续跑：页面类型=' + kind + '，阶段=' + st.phase + '，classId=' + st.classId);
        if (kind === 'unit') {
            if (['start', 'unit', 'unitWorking', 'videoOnly'].indexOf(st.phase) >= 0) runUnitPhase();
            else if (st.phase === 'quizList') {
                st.navAttempts = st.navAttempts || { quizList: 0 };
                const attempts = Number(st.navAttempts.quizList) || 0;
                if (attempts >= 1 && st.quizQueue && st.quizQueue.length) {
                    st.phase = 'quiz';
                    st.quizCursor = 0;
                    saveState(st);
                    setStatus('➡️ 用课程页发现的测验链接继续');
                    location.href = st.quizQueue[0].url;
                    return;
                }
                if (attempts >= 3) {
                    if (st.quizQueue && st.quizQueue.length) {
                        st.phase = 'quiz';
                        st.quizCursor = 0;
                        saveState(st);
                        location.href = st.quizQueue[0].url;
                        return;
                    }
                    if (cfg.skipEmptyPhases) {
                        logLine('测验列表反复打不开，自动跳过测验阶段');
                        setStatus('ℹ️ 未发现可用的测验，自动进入讨论');
                        startTopicsPhase();
                        return;
                    }
                    setStatus('⚠️ 测验列表反复打不开，已暂停等待处理', 'warn');
                    showActionBar('测验列表页反复跳回目录/打不开，没识别到测验。可以重试，或跳过测验。', [
                        { label: '重试打开列表', onClick: function () { st.navAttempts.quizList = 0; saveState(st); location.href = st.quizListUrl || (originOf() + '/class/' + st.classId + '/quiz'); } },
                        { label: '跳过测验，继续讨论', style: 'gray', onClick: function () { startTopicsPhase(); } },
                        { label: '停止', style: 'red', onClick: stopAll }
                    ]);
                    return;
                }
                st.navAttempts.quizList = attempts + 1;
                saveState(st);
                location.href = st.quizListUrl || (originOf() + '/class/' + st.classId + '/quiz');
            } else if (st.phase === 'topics') startTopicsPhase();
            else if (st.phase === 'pages') {
                // 课件页没打开/被踢回目录：跳过当前，继续下一个
                const cur = st.pageQueue && st.pageQueue[st.pageCursor];
                if (cur) markPageDone(st, cur.chapterId);
                st.pageCursor = (Number(st.pageCursor) || 0) + 1;
                saveState(st);
                if (st.pageQueue && st.pageCursor < st.pageQueue.length && st.pageQueue[st.pageCursor].url) {
                    location.href = st.pageQueue[st.pageCursor].url;
                } else {
                    proceedAfterPages(st);
                }
            } else if (st.phase === 'unitFailed') {
                setStatus('⚠️ 上次刷课阶段失败了，等待处理', 'warn');
                showActionBar('上次读取课程目录/上报视频进度失败了。可以重试，或直接跳过视频去处理测验/讨论。', [
                    { label: '重试刷课', onClick: function () { st.phase = 'unit'; saveState(st); runUnitPhase(); } },
                    { label: '跳过视频', style: 'gray', onClick: function () {
                        st.phase = 'quizList';
                        saveState(st);
                        location.href = originOf() + '/class/' + st.classId + '/quiz';
                    } },
                    { label: '停止', style: 'red', onClick: stopAll }
                ]);
            }
            return;
        }
        if (kind === 'quizList') { handleQuizListPage(); return; }
        if (kind === 'quiz' || kind === 'exam' || kind === 'assignment') {
            if (st.phase === 'quiz') handleQuizPage(false);
            return;
        }
        if (kind === 'quizResult') {
            if (st.phase !== 'quiz') return;
            const key = detectQuizId();
            markQuizDone(st, key);
            setStatus('✅ 测验已提交（结果页），继续下一套…');
            setTimeout(function () { gotoNextQuiz(st); }, 1000);
            return;
        }
        if (kind === 'chapter') {
            if (st.phase === 'pages') { handlePageChapter(st); return; }
            if (st.phase === 'topics') {
                // 讨论页可能会晚一点渲染，先等一等再判断
                waitFor(function () { return isTopicPage(); }, 15000, 500).then(function (ok) {
                    if (ok) {
                        handleTopicPage(false);
                    } else {
                        setStatus('⚠️ 当前章节不像讨论页面，已暂停并等待处理', 'warn');
                        showActionBar('当前章节没识别到讨论页面结构，可能目录数据有误。可继续尝试本页，或跳过。', [
                            { label: '仍处理本页', onClick: function () { handleTopicPage(true); } },
                            { label: '跳过本讨论', style: 'gray', onClick: function () {
                                markTopicDone(st, detectChapterId() || (st.topicQueue[st.topicCursor] && st.topicQueue[st.topicCursor].chapterId));
                                advanceTopic(st);
                            } },
                            { label: '停止', style: 'red', onClick: stopAll }
                        ]);
                    }
                });
                return;
            }
            if (isTopicPage()) {
                if (st.phase === 'start' || st.phase === 'unit') startTopicsPhase();
            } else if (st.phase === 'start' || st.phase === 'unit') {
                runUnitPhase();
            }
            return;
        }
        if (kind === 'other') {
            // 兼容 hash/query 路由：即使 pageKind 认不出，也尝试按内容判断
            if (st.phase === 'pages') { handlePageChapter(st); return; }
            if (st.phase === 'topics' && isTopicPage()) { handleTopicPage(false); return; }
            if (st.phase === 'quiz' && hasQuizPaper()) { handleQuizPage(false); return; }
            setStatus('当前页面不是课程学习页，任务保留，进入课程后自动继续。');
        }
    }

    // SPA / hash 路由切换时重新判断页面类型
    let routeTimer = null;
    function onRouteMaybeChanged() {
        if (!isLearningContext()) return;
        if (routeTimer) clearTimeout(routeTimer);
        routeTimer = setTimeout(function () {
            routeTimer = null;
            try { autoRunOnPage(); } catch (e) { console.error(TAG, e); }
        }, 900);
    }
    try {
        window.addEventListener('hashchange', onRouteMaybeChanged);
        window.addEventListener('popstate', onRouteMaybeChanged);
    } catch (e) { }

    function boot() {
        if (!isLearningContext()) {
            // 在课程详情页给个提示，避免用户以为脚本没装好
            try {
                if (/courses?\/detail|\/course\/detail/i.test(location.hash || '')) {
                    if (document.body) ensureUIRoot();
                    setTimeout(function () { toast('请先点「开始学习/继续学习」进入课程页面，助手面板会在学习页出现'); }, 1200);
                }
            } catch (e) { }
            return;
        }
        if (document.body && !ui.panel) ensurePanel();
        try { initVideoQuizAuto(); } catch (e) { }
        setTimeout(function () {
            try { autoRunOnPage(); } catch (e) { console.error(TAG, e); }
        }, 1000);
    }

    // 注册菜单
    try {
        GM_registerMenuCommand('⚙️ 打开设置', showSettings);
        GM_registerMenuCommand('🔄 重置本课程进度', resetProgress);
        GM_registerMenuCommand('⏹ 停止自动任务', stopAll);
    } catch (e) { }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
