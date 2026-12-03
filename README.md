# 高校邦全能助手

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Version](https://img.shields.io/badge/version-1.1.0-blue)

**仓库：<https://github.com/Shiliang-vector/gaoxiaobang-helper>**

> 👉 [**点此直接安装用户脚本**](https://raw.githubusercontent.com/Shiliang-vector/gaoxiaobang-helper/main/gaoxiaobang-helper.user.js)

一个 Tampermonkey（篡改猴）用户脚本，把高校邦网课的视频、页面、课件、测验和讨论整合到**一个面板**里：

| 功能 | 说明 |
|---|---|
| 视频/页面/PPT | 批量调用平台接口完成进度 |
| Courseware 课件 | 逐页打开，让平台自身记录学习状态 |
| 测验 | 从官方答案页取答案，自动逐套切换作答；支持自动/手动交卷 |
| 讨论 | 接入任意 OpenAI 兼容大模型，生成并填入回复 |
| 视频弹题 | 自动作答 `.correctAnswer` 中的随堂题 |

![面板截图](https://i.imgs.ovh/2026/12/03/f7e75d2c5e3ce3067fa60087344d3068.png)

> ⚠️ 本项目仅供 JavaScript / 浏览器自动化技术学习交流。这类自动化大概率不符合平台用户协议，可能导致成绩作废或账号受限；使用风险由使用者自行承担。

---

## 功能概览

1. **一键完成视频/页面/PPT 进度** —— 调用高校邦自身的章节进度接口，不需要逐个点视频。
2. **自动切换并作答每一套测验** —— 从官方答案页 `/submission/1` 读取 `questionList` 中的正确答案，自动点选；**可选自动交卷或手动交卷**。
3. **课件/PPT 自动完成** —— `Courseware` 类型逐个打开页面，让平台自己上报学习记录；`Ppt` 类型直接调用平台 `/log/ppt/...` 接口上报进度。
4. **讨论题接入通用大模型 API** —— 读取讨论题目，调用 OpenAI 兼容接口生成中文回复，写入 UEditor，可选自动发布或手动发布。
5. **视频里的随堂弹题自动作答**（`.correctAnswer` 里现成的答案）。

---

## 一、安装

1. 浏览器安装 **Tampermonkey** 扩展。
2. 打开 Tampermonkey 管理面板 →「添加新脚本」→ 删除模板内容 → 把
   [`gaoxiaobang-helper.user.js`](./gaoxiaobang-helper.user.js) 的全部内容粘贴进去 → **Ctrl+S 保存**。
3. 也可以直接打开 [raw 安装地址](https://raw.githubusercontent.com/Shiliang-vector/gaoxiaobang-helper/main/gaoxiaobang-helper.user.js)，Tampermonkey 会弹出安装页；或把 `.user.js` 文件拖进浏览器窗口。

脚本会加载到 `*.gaoxiaobang.com`，但**面板只在课程学习页出现**（`*.class.gaoxiaobang.com` 的 `/class/...` 页面）。学校首页、CAS 登录页、门户页和课程详情页不会显示面板，也不会自动操作。

首次运行 Tampermonkey 可能询问「是否允许跨域请求」——讨论题要调用大模型 API，需要允许（脚本已声明 `@connect *`）。

---

## 二、第一次配置（只需一次）

打开任意一门课的学习页面，右下角会出现蓝色面板 **「🚀 高校邦全能助手」**，点 **「⚙️ 设置」**：

| 配置项 | 说明 |
|---|---|
| AI 接口地址 | OpenAI 兼容的 `/chat/completions` 完整地址 |
| API Key | 你的大模型 Key（只保存在本机 Tampermonkey 存储里，脚本不会上传） |
| 模型名称 | 例如 `deepseek-chat`、`qwen-plus`、`glm-4-flash` |
| 温度 | 讨论生成建议 0.7；越低越保守 |
| 讨论字数 | 默认 450 字，按课程要求改 |
| 讨论额外要求 | 可留空；例如「结合本课程内容」 |
| 空阶段自动跳过 | 没有测验/讨论时自动继续下一步；默认开启，关闭后失败会停下来等手动选择 |

常用接口示例：

| 服务 | API 地址 | 模型 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com/chat/completions` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1/chat/completions` | `gpt-4o-mini` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | `qwen-plus` |
| Kimi | `https://api.moonshot.cn/v1/chat/completions` | `moonshot-v1-8k` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4/chat/completions` | `glm-4-flash` |

如果你以前装过「高校邦小测AI助手 / 高校邦网课助手」，脚本会自动读取它保存的 `deepseek_api_key` 等配置，一般不用重新填。

**只有讨论题需要 API**。视频、测验答案默认都不走大模型（测验可在设置里打开「答案页失败时用AI兜底」，默认关闭，AI 答案不保证正确）。

---

## 三、面板按钮

| 按钮 | 作用 |
|---|---|
| **🚀 一键全自动** | 刷完视频/页面 → 打开测验列表 → 逐套作答 → 逐条讨论 |
| **📹 只刷视频** | 只上报视频/页面进度，不碰测验和讨论 |
| **📝 答本页测验** | 只处理当前测验页（填答案；按设置自动交卷，或留给你手动交卷） |
| **💬 AI答本页讨论** | 只处理当前讨论页（生成并写入；按设置自动发布，或留给你手动发布） |
| **⚙️ 设置** | 上面那些开关和 AI 配置 |
| **⏹ 停止** | 立即停止自动任务，保留进度 |
| **🔄 重置** | 清除本课程的自动任务记录（下次「一键全自动」从零开始） |

> 面板可以点标题栏右边的「—」收起。日志区在面板底部，点「运行日志」展开。

---

## 四、一键全自动的完整流程

点「🚀 一键全自动」后，脚本会：

1. 打开当前课程的目录页 `/class/{classId}/unit`；
2. 从 `unitList` / 页面目录读取全部章节，分类为：视频、图文、讨论、测验；
3. **并发上报所有视频进度**（使用高校邦自身的章节/视频接口），并 GET 一遍图文章节、上报 PPT 课件；
4. **逐个打开课件（Courseware）章节**，等平台自身的 `CourseWareLearn` 学习记录上报完成再打开下一个；
5. 打开 `/class/{classId}/quiz` 测验列表，自动识别每一套测验的链接；
6. 逐套进入测验页：
   - 等待题目渲染；
   - 读取官方答案页 `/submission/1`，解析 `questionList` 里的 `correct` 标记；
   - 按 `answerId` 点选全部正确选项，并校验勾选数量；
   - **自动交卷**（默认）：点「交卷/提交」→ 等确认弹窗 → 点「确认」→ 检测结果页 → 下一套；
   - **手动交卷**（关闭「测验自动交卷」）：填好后弹出「答案预览」和提示条，你点提交；脚本检测到已提交后自动切下一套；
7. 测验全部完成后，逐条打开讨论章节：
   - 读取讨论题目；
   - 调大模型生成正文；
   - 写入 UEditor；
   - **自动发布**（默认）或留给你手动发布；
8. 全部完成后面板提示，任务记录保留。

> 没有测验、没有讨论，或测验列表打不开时，默认会**自动跳过该阶段**继续下一步（可在设置里关闭「空阶段自动跳过」）。

所有进度、队列都按课程 `classId` 存在 Tampermonkey 存储里，**刷新/跳页/关标签页后重新打开课程会自动续跑**。超过 8 小时的旧任务不会自动续跑，避免隔天打开课程被突然操作。

---

## 五、自动交卷 / 手动交卷

### 自动交卷（默认开）

只有满足下面条件才会自动交卷：

- 每一道题都成功点选了正确答案（脚本会二次校验 `checked` 数量）；
- 没有未填的填空题/输入框（可用设置里的「有填空题仍自动交卷」强制忽略）。

只要有一题没填上，脚本**不会赌一把**，而是停下来显示「答案预览」，让你手动补全或选择「仍然自动交卷」。

### 手动交卷（关闭「测验自动交卷」）

脚本填好全部答案后：

- 右下角弹出答案预览；
- 页面底部出现提示条「答案已填好，请检查后手动点击交卷」；
- 你手动提交后，脚本检测到提交成功（结果页/成绩区块）会自动进入下一套；
- 如果检测不到，点提示条上的「我已提交/下一个」即可。

测验机会通常只有 1~3 次，建议第一次先关掉自动交卷，确认答案填得对，再打开。

---

## 六、讨论题

- 默认使用你配置的 OpenAI 兼容接口，要求模型写 300~500 字、分 3~4 段、像学生自己写的中文回复。
- 生成后写入 UEditor 编辑器（`window.UE` / iframe 两种方式都兼容）。
- 「讨论自动发布」**默认开**；如果不放心，关掉它：脚本只填内容，你自己点「回复/发布」，发布后脚本检测到 `.post-submit-edit` 会自动继续。
- 如果写入编辑器失败，正文会打印到浏览器控制台（F12），可手动复制粘贴。

---

## 七、常见问题

### 1. 右下角没有面板

- 确认当前是课程**学习页**（地址里带 `/class/数字/...`，域名通常是 `xxx.class.gaoxiaobang.com`），不是学校首页或课程详情页；
- 刷新页面；确认 Tampermonkey 里脚本是启用状态；
- 如果安装前页面已打开，需要刷新或重新进入课程。

### 2. 提示「未识别到课程章节」

- 你不在课程学习页。先点课程进入学习页面，再点按钮；或检查左侧目录是否加载出来。
- 页面结构大改时也会这样，请把面板日志和 F12 Console 里 `[高校邦助手]` 开头的输出保留下来。

### 3. 提示「没有发现测验」

- 课程确实没有测验；或测验列表不在 `/class/{classId}/quiz`；
- 新版会先从**课程页的测验链接/「测验」标签**里收集测验，再打开 `/quiz` 列表；如果列表还是空的，会暂停并弹出操作条（重试 / 跳过测验 / 停止），不会像旧版那样直接跳去讨论；
- 可以自己点开任意一套测验，点「📝 答本页测验」，确认能作答；
- 面板日志里会打印一行「测验页诊断：… .quiz-item=… 测验链接=… 答题按钮=…」，如果仍然识别不到，欢迎提交 issue 并附上这行日志。

### 4. 提示「没有取到答案（答案页无 questionList）」

可能原因：

- 登录状态失效（接口跳回登录页）；
- 该测验没有开放答案页，或答案页不是 `/submission/1`；
- 页面结构变化。

新版会先按公开答案脚本常用的方式用 **XHR** 取 `/submission/1`，再用 `fetch` 兜底；取到页面后先解析 `questionList`，**不会因为页面里出现“登录”字样就提前放弃**。如果仍失败，日志会给出：

- `答案页已返回（N 字节，/class/.../submission/1），但没解析出 questionList` —— 页面取到了但解析失败；
- `答案页 questionList 片段：...` —— 解析失败时截取的前 180 字；
- `答案页确实跳到了登录页` —— 只有标题/表单明显是登录页时才提示。

处理：重新登录后刷新；或打开设置里的「答案页失败时用AI兜底」（**AI 答案不保证正确，默认关**）。也可以点「答本页测验」看到「答案预览」后手动完成。

### 5. 自动交卷没有发生

- 有题目没点中或还有填空题——看答案预览和日志；
- 交卷确认弹窗的按钮文字/结构变了——脚本会停下来提示，手动点一次「确认」即可；
- 页面本身卡住。

### 6. 讨论生成失败

- 检查 API 地址、Key、模型名；日志里会有 HTTP 状态和返回片段；
- 推理模型可能返回空正文，换成 `deepseek-chat`、`qwen-plus`、`glm-4-flash` 这类非推理模型；
- 关掉「讨论自动发布」先只填内容，确认效果。

### 7. 想重新来一遍

点面板「🔄 重置」，或 Tampermonkey 菜单里的「重置本课程进度」。已提交的测验/已回复的讨论不会因此撤销。

---

## 八、技术说明（给想改代码的人）

- 入口：`@match *://*.gaoxiaobang.com/*`（只在学习页显示面板），`@run-at document-start`（为了尽早挂网络监听）。
- 界面：面板、设置弹窗、答案预览、提示条都放在 **Shadow DOM** 里，站点自己的 `.gxb-*` 同名样式不会再把面板撑大或挤歪。
- 状态：按 `gxb_allinone_state_v1_{classId}` 存在 `GM_setValue`；配置存在 `gxb_allinone_cfg_v1`。点「停止」或「重置」后，旧任务不会再把状态写回来。
- 视频上报：
  - `GET /class/{classId}/chapter/{chapterId}/api`
  - `POST /log/video/{chapterId}/{classId}/api`，body 为 `data=[{"state":"listening","level":2,"ch":seconds,"mh":0}]`
- 测验答案：
  - 先看当前页 `window.questionList` 是否自带 `correct`；
  - 否则按原答案脚本的方式用 **XHR** 抓 `当前测验 URL + /submission/1`（2、3 兜底），再 `fetch` 兜底；
  - 优先静态解析内联 `questionList`；解析不全时退回原脚本做法：把含 `questionList` 的脚本注入页面执行，读取替换后的唯一变量；
  - 按 `answerId` 点击 `i[answer_id]`，用 `checked` 类校验；
  - 交卷：`#quizSubmit` 或 `.quiz-option .gxb-btn-pri`，确认弹窗 `.gxb-sure` 或文字「确认/确定」。
- 测验列表：
  - 先从课程页/目录里的 `a[href*="/quiz/"]`、`/exam/`、`/assignment/` 链接收集队列；
  - 找不到就尝试点击「测验」标签；再不行才打开 `/class/{classId}/quiz`；
  - 列表页解析 `.quiz-item` / 答题按钮；都失败时暂停并给出操作条，不静默跳过；
  - 如果课程页已经拿到测验链接，会直接逐套打开，不依赖列表页能不能打开。
- 讨论：
  - 题目：`.topic-content` / `.topic-subject-container`；
  - 编辑器：`window.UE.instants` 的 `setContent`，或 `iframe[id^="ueditor_"]` 的 body；
  - 发布：`.post-submit-update` / `i.post-submit` / 文字「回复/发表/发布」。
- 已知限制：
  - 测验列表/讨论页的 DOM 结构随平台改版可能变化，脚本里都写了备选选择器和日志；
  - 不修改播放速度，也不模拟真实观看时长（进度通过平台自己的接口上报）；
  - 仅保证 OpenAI 兼容协议，Claude/Gemini 原生协议不在支持范围。

---

## 九、免责声明

本脚本仅供学习 JavaScript / 浏览器自动化技术使用。使用即表示你自行承担平台用户协议、学术诚信和账号安全方面的一切后果。请勿用于代刷、收费或其他违规用途。

---

## 十、隐私与安全

- 脚本不包含任何账号、Cookie、Token 或个人信息。
- 大模型 API Key 只保存在本机 Tampermonkey 的 `GM_setValue` 存储中，不会写入源码，也不会发送给本项目作者。
- 脚本只访问当前高校邦学习页面及你自行配置的大模型接口；不会上传课程数据到其它服务器。
- 仓库中的 `research/`、本地路径、测试截图等均不会随开源仓库发布（见 `.gitignore`）。

## 十一、参与贡献

欢迎提交 Issue / Pull Request：

1. Fork 本仓库；
2. 新建分支：`git checkout -b fix/xxx`；
3. 修改脚本或文档；
4. 运行测试：`node tests/core.test.mjs && node tests/load.test.mjs`；
5. 提交 PR，并说明平台页面结构/复现步骤。

> 平台随时可能改版；提交问题时请附面板日志（可隐去学校、姓名、课程等个人信息）。

## 十二、参考与致谢

本项目的接口与页面结构调研参考了以下公开脚本/项目，感谢原作者：

- [高校邦刷课脚本（ScriptCat）](https://scriptcat.org/zh-CN/script-show-page/5916)
- [高校邦全能助手（Greasy Fork）](https://greasyfork.org/zh-CN/scripts/575598)
- [Thejiuyi/gaoxiaobang-helper](https://github.com/Thejiuyi/gaoxiaobang-helper)

本项目为独立重写实现；如涉及版权问题，请提交 Issue 联系处理。

## 十三、许可证

本项目使用 [MIT License](LICENSE) 开源。
