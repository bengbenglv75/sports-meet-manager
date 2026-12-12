# 运动会管理系统（纯前端 · 零安装）

一个不需要安装、不需要构建、不需要服务器的运动会管理工具。把整包拷到任意电脑，双击启动器即可使用，数据保存在浏览器本地。

## 快速开始

- macOS：双击 `start.command`
- Windows：双击 `start.bat`
- 也可以直接双击 `index.html`

> 数据默认存在 localStorage，重要节点请到「导出中心」备份。

## 云端配置（仅联网功能需要）

1. 把 `cloud-config.example.js` 复制为 `cloud-config.js`
2. 将 `YOUR_PUBLISHABLE_KEY_HERE` 换成你自己的 WorkBuddy Cloud publishableKey
3. `cloud-config.js` 已在 `.gitignore` 排除，含敏感信息，不会也不应提交

纯离线使用无需 key；不配置时页面仍可加载，只是云功能不可用。
## 功能页面

初始设置 / 名单管理 / 赛程编排 / 现场录分 / 实时积分 / 名次统计 / 纪录查询 / 导出中心。

## 文件职责

| 文件 | 职责 |
|------|------|
| `index.html` | 页面骨架 |
| `style.css` | 样式 |
| `store.js` | localStorage 数据层 |
| `domain.js` | 业务算法（纯函数） |
| `ui.js` | 界面与交互 |
| `tests.html` + `domain.test.js` | 领域自检 |

## 技术说明

纯静态 HTML + 原生 JS，无框架、无 npm、无打包。CSV 原生解析，XLSX 通过随包的 `libs/xlsx.full.min.js` 离线支持，缺失时回退 CDN。

图片识别成绩默认走零联网的提示词通道；可选在导出中心配置视觉模型接口开启自动识别，API Key 只存本机浏览器。
