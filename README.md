# 科研想法管理 v2

项目式科研任务管理:项目 → 任务 → 子步骤,支持日历 deadline、自动轻重缓急评分、进展时间线、全自动 GitHub 同步与版本回滚。

## 一、快速试用(本地模式,零配置)

1. 双击 `web\index.html`(用 Edge 或 Chrome 打开)。
2. 首次打开是示例数据,四个标签页都可以点:日历 / 今日 / 项目 / 设置。
3. 想直接看你的真实数据:打开「设置 → 📥 导入 JSON」,选择旧版 `app\data.json`,会自动迁移成新版格式。
4. 本地模式下数据只存在这个浏览器里,不会上传、不会跨设备。要跨设备继续往下看。

## 二、启用 GitHub 全自动同步(每台电脑一次)

1. 确认你有私有仓库 `brweg/research-ideas`(存放数据,不公开)。
2. 创建「编辑令牌」:
   - 打开 github.com → 头像 → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token
   - Repository access:Only select repositories → 勾选 `research-ideas`
   - Permissions → Repository permissions:`Contents: Read and write`;`Metadata: Read-only`(默认)
   - 生成后复制 `github_pat_` 开头的令牌
3. 回到网页 → 设置 → 填仓库所有者和仓库名 → 粘贴令牌 → 保存并启用。
4. 打开自动拉取最新,保存 2 秒后自动上传;断网也能编辑,联网自动补传。
5. 如果仓库里有旧版 `app/data.json`,第一次启用会提示「一键迁移」,确认即可,旧文件不会删除。

第二台电脑只需重复第 3 步,无需装任何软件。

## 三、手机只读

1. 再创建一个「只读令牌」,步骤同上,唯一区别:`Contents: Read-only`。
2. 电脑上的设置页 → 手机只读 → 粘贴只读令牌 → 生成链接。
3. 把链接发到手机收藏,打开就是最新只读版,只能看不能改。

## 四、历史版本与回滚

- 设置 → 历史版本:列出 data.json 的每次提交(每次保存自动形成一条)。
- 点「预览」看该版本内容概况,点「恢复」生成一条新历史并回到该版本,随时可再回滚。
- 两台电脑同时编辑冲突时,以后保存的一台为准,另一台的版本自动保留在历史里,不会丢。

## 五、数据备份

- 设置 → 导出 JSON:下载完整备份。
- 设置 → 导入 JSON:支持新格式与旧版格式(自动迁移)。

## 六、发布上线(把页面托管到 GitHub Pages)

> 建议先用本地模式确认满意,再发布。发布后电脑和手机都直接打开网址使用。

1. 在 GitHub 新建一个**公开空仓库** `research-ideas-web`(不要勾选 README)。公开没关系,里面只有页面代码,没有任何数据。
2. 在 PowerShell 里执行(这就是全部需要推送的内容):

```powershell
cd 'C:\Users\m1560\Desktop\科研想法管理\web'
git init
git add -A
git commit -m 'v2 第一版'
git branch -M main
git remote add origin git@github.com:brweg/research-ideas-web.git
git push -u origin main
```

3. 打开仓库页面 → Settings → Pages → Source 选「Deploy from a branch」→ 分支选 `main`、目录选 `/ (root)` → Save。
4. 等 1-2 分钟,访问 `https://brweg.github.io/research-ideas-web/`,电脑上粘贴编辑令牌即可用。
5. 以后更新页面代码:在 `web` 文件夹里执行:

```powershell
git add -A
git commit -m '更新说明'
git push
```

## 七、常见问题

- 令牌忘了/不放心:github.com → Settings → Developer settings → 撤销该令牌,重新生成再粘贴。
- 手机链接打不开:检查令牌权限是否为 Contents 只读;GitHub 偶尔慢,刷新重试。
- 数据仓库必须保持私有;壳仓库必须公开(但里面没有数据)。
- 旧版文件(app\、挂件、bat)已经退役,可以保留或自行删除,不影响新系统。

## 目录结构

- `index.html` 页面骨架
- `style.css` 样式
- `logic.js` 纯逻辑(迁移/评分/进度,可在 Node 中测试)
- `app.js` 应用主逻辑(渲染/GitHub 同步/交互)
- `test/logic.test.js` 逻辑测试(node test/logic.test.js)
- `README.md` 本文件

## 更新记录

- v1.1(2026-08-14):子步骤增加明确的状态下拉(未开始0 / 进行中50 / 完成100),点击左侧方框=一键完成、再点取消;任务详情底部新增「完成并归档」,项目页底部可展开「已完成」列表并一键恢复;子步骤备注框加大。

- v1.2(2026-08-14):已完成(归档)任务不再出现在项目页,统一在「全部项目」页底部单独一栏展示并可展开/恢复;左侧栏不再显示已归档项目,归档项目归入总览页「已归档项目」一栏;新建任务时可选择或直接新建分组,项目页新增「📂 分组」管理(改名/删除/添加),任务详情里也可一键新建分组。
