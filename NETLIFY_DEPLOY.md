# 部署到 Netlify

这个版本使用 Netlify Functions 和 Netlify Blobs，不依赖本项目中的 `server.js`。房间和游戏状态会保存到 Netlify Blobs，玩家通过轮询同步。

## 推荐方式：Git 部署

1. 把整个项目上传到 GitHub、GitLab 或 Bitbucket。
2. 在 Netlify 中选择 **Add new site → Import an existing project**。
3. 选择仓库，并使用根目录中的 `netlify.toml`。
4. Build command：`npm run build:netlify`
5. Publish directory：`netlify-dist`
6. 部署完成后，把 Netlify 提供的 HTTPS 域名发给朋友。

Netlify 安装依赖时会读取根目录 `package.json` 中的 `@netlify/blobs`。

## 手动构建

```bash
npm install
npm run build:netlify
```

构建后的静态站点在 `netlify-dist/`。注意：Netlify Blobs 函数需要 Netlify Functions 运行环境，单纯拖拽静态文件不会启用联机后端。

## 管理员码头编辑器

服务器部署后不再通过 localhost 判断管理员。请在 Netlify 的 Environment variables 中设置一个随机且保密的 `ADMIN_TOKEN`，然后使用：

```text
https://你的站点.netlify.app/?admin=你的ADMIN_TOKEN
```

其他玩家不知道这个链接时看不到码头布局编辑按钮。

## 同步机制

- 浏览器每 800 毫秒获取一次最新房间状态。
- 玩家操作通过 Netlify Function 校验后写入 Netlify Blobs。
- 人机行动由房主的轮询请求触发，并写回同一房间状态。
