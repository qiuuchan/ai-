# AI 多账号管理器（开源版）

一个基于 Electron 的 AI 平台多账号管理工具，支持在一个窗口中同时登录、切换和管理多个 AI 账号。

## 支持平台

- 豆包（doubao.com）
- 通义千问（tongyi.aliyun.com/qianwen）
- Dola（dola.com）
- KIMI（kimi.moonshot.cn）
- oiioii（oiioii.ai）
- nano（xcgai.cn）
- lovart（lovart.ai）
- 即梦（jimeng.jianying.com）
- 自定义网站

## 主要功能

- 多账号独立会话：每个账号使用独立的 Electron partition，互不干扰
- 资源捕获：自动捕获页面中的图片、视频资源到侧边栏
- 下载管理：支持一键下载、批量下载、拖拽文件
- 账号导入/导出：支持备份和迁移账号数据及登录状态
- 外部浏览器登录辅助：可通过 Chrome/Edge 完成登录后同步 Cookie
- 浏览器兼容性处理：自动注入 User-Agent、请求头，屏蔽 WebAuthn/Passkey 弹窗

## 项目结构

```
D:/Auto-web/doubao
├── resources/app-asar-extracted/   # 应用源码
│   ├── src/                        # 主进程代码
│   │   ├── main.js                 # 主进程入口
│   │   ├── preload.js              # 预加载脚本
│   │   └── ...                     # 其他主进程/注入脚本
│   ├── renderer/                   # 渲染进程代码
│   │   ├── index.html
│   │   ├── app.js
│   │   └── styles.css
│   ├── extensions/                 # 内置浏览器扩展
│   └── package.json
├── package.json                    # 开发入口
├── README.md
└── LICENSE
```

## 开发环境

- Node.js 18+
- npm 或 yarn
- Windows（部分功能依赖 Windows 环境，如外部浏览器登录辅助）

## 本地运行

```bash
# 安装 Electron 开发依赖
npm install

# 启动应用
npm start
```

或直接进入源码目录运行：

```bash
cd resources/app-asar-extracted
npm install
npx electron .
```

## 调试

设置环境变量开启调试日志：

```bash
npm run dev
```

开启远程调试端口：

```bash
npm run debug
```

## 打包

使用 electron-builder 打包：

```bash
npm install
cd resources/app-asar-extracted
npx electron-builder --win
```

## 开源说明

本项目已移除原商业版的激活码验证、设备绑定、卡密登录等限制，以 MIT 协议完全开源，任何人都可以免费使用、修改和分发。

## 免责声明

本项目仅作为浏览器自动化和账号管理工具，不存储、不传输任何用户账号密码。用户需自行遵守各 AI 平台的服务条款。下载的资源版权归原平台所有，请勿用于侵权或商业用途。
