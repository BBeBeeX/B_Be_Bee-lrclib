# B_Be_Bee-lrclib（LRCLIB 默认歌词源）

BBeBee 的官方默认歌词源：将 [lrclib.net](https://lrclib.net) 开放 API 的百万级逐行同步 LRC 与纯文本歌词接入 BBeBee 歌词源体系。

遵循平台「源是文档不是插件」的设计模型：
- `src/source.json` 声明元数据（不含 `script`）；
- `src/source.js` 提供在 QuickJS 沙盒中执行的 `searchLyrics` 脚本；
- 编译时将 `src/source.js` 内联为根目录单文件 `index.json` 的 `script` 字段。

## 核心参数说明

- **文档 ID (`id`)**：严格锁定为 `"builtin-lrclib"`（App 内置源硬识别与自动升级所依赖的唯一标识，不得随意修改）。
- **源名称 (`name`)**：`"LRCLIB (默认歌词源)"`。
- **域名白名单 (`allowedHosts`)**：包含 `["lrclib.net"]`，沙盒网络代理据此进行外发请求鉴权。
- **沙盒契约 (`searchLyrics`)**：
  - 接收参数：`{ title, artist, duration }`；
  - 宿主提供环境：`httpFetch(url, options)`。

## 抓取策略

脚本执行先精准后模糊的三级匹配策略：

| 级别 | 请求端点 | 匹配规则与策略 |
|---|---|---|
| **1. 精确匹配** | `/api/get?track_name&artist_name(&duration)` | 先用 `cleanTitle` 清理 `(Remastered)`、`- Live` 等后缀尝试，未命中再用原始标题。命中即返回：逐行同步歌词优先，其次纯文本；纯音乐返回 `[00:00.00]纯音乐，请欣赏` |
| **2. 模糊搜索** | `/api/search?q="歌手 标题"` | 按时长（毫秒折算为秒）分档窗口匹配：同步歌词 ±3s → ±5s，纯文本 ±5s；音频时长未知时不限时长，兜底取第一条同步歌词或纯文本 |
| **3. 兜底搜索** | `/api/search?q=标题` | 仅标题纯词搜索兜底；音频时长已知时同样只接受 5 秒时长窗口内的结果 |

**时长约束**：已知音频时长时，三个级别返回的候选歌词时长与音频时长的差距必须在 5 秒之内（含 5 秒，按未取整的精确时长比较，见脚本常量 `DURATION_TOLERANCE_SEC`）；没有任何候选满足时返回 `null`，而不是退而返回时长不匹配的歌词。音频时长未知（`duration` 缺失或为 0）时无从比较，才使用不限时长的兜底匹配。

## 目录结构

```
.
├── .github/workflows/
│   └── validate.yml   # GitHub Actions CI 自动化门禁
├── scripts/
│   ├── compile.mjs    # 单文件 index.json 编译器（内联 source.js 到 script）
│   └── validate.mjs   # 源码可读性、字节复现、Schema 门禁及负向测试
├── src/
│   ├── source.json    # 歌词源元数据（id 严格为 builtin-lrclib）
│   └── source.js      # searchLyrics 沙盒执行脚本
├── index.json         # 编译产物（单文件，2 空格缩进，稳定排序，完整内联）
├── package.json
└── README.md
```

## 构建方法

使用 Node.js 运行构建脚本，将 `src/source.json` 与 `src/source.js` 编译为根目录单文件 `index.json`：

```bash
node scripts/compile.mjs
# 或使用 npm 脚本
npm run compile
```

编译输出格式规范：2 空格缩进，稳定键顺序，末尾保留单个换行。

## 校验方法

运行验证门禁：

```bash
node scripts/validate.mjs
# 或使用 npm 脚本
npm run validate
```

验证项包括：
1. **源码可读性门禁**：拒绝混淆代码、大单行 blob、`eval` / 动态 `Function`，要求包含清晰可读注释与格式化结构；
2. **逐字节复现门禁**：重新在内存中编译源码，与磁盘上的 `index.json` 进行逐字节（byte-for-byte）比对，确保完全一致；
3. **JSON 格式与 Schema 校验**：验证根目录 `index.json` 为合法 JSON，且 `id` 必须严格等于 `"builtin-lrclib"`，包含非空 `script`、`allowedHosts` 等。

### 运行内置负向测试

```bash
node scripts/validate.mjs --test
# 或使用 npm 脚本
npm run test
```

负向测试会自动注入混淆样本、非法 id 样本、缺少 script 样本、逐字节篡改样本等，验证校验门禁能够准确识别错误并退出非零状态码。

## 版本与内置升级

`src/source.json` 中的 `version` 字段代表内置源版本。BBeBee App 在初始化时，会对持久化存储中同 id 的定义进行版本对比，检测到新版本时会自动增量更新，同时保留用户的启用状态与偏好设置。
