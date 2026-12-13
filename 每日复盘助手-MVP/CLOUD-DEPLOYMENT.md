# 拾日云端部署方案

目标是让华为手机直接访问 HTTPS 地址，电脑关机后仍能使用。当前应用使用 SQLite 和图片文件，因此需要一个**带持久化磁盘的 Node.js 云服务**。不要部署到没有持久化磁盘的静态托管或普通无状态 Serverless，否则重启后可能丢失数据。

## 推荐方案：Railway + 持久化 Volume

Railway 会提供 HTTPS 公网地址，适合这个无需改写业务逻辑的 Node 版本。持久化 Volume 挂载到 `/app/data` 后，SQLite 数据库和 `/app/data/uploads` 图片会在服务重启或重新部署后保留。

1. 在电脑打开 <https://railway.app>，用 GitHub 登录并创建一个 Project。
2. 将本目录中的**文件内容**上传到自己的 GitHub 私有仓库；不要把 ZIP 文件作为唯一文件上传，也不要再套一层 `daily-review/` 目录。仓库首页应直接看到 `Dockerfile`、`railway.json`、`package.json`、`server.mjs`、`public/` 和 `lib/`。
3. Railway 识别根目录的 `Dockerfile` 和 `railway.json`，启动命令是 `npm start`。
4. 在服务设置中添加 Volume，挂载路径填写 `/app/data`。
5. 添加变量：

   ```text
   HOST=0.0.0.0
   DATA_DIR=/app/data
   APP_PASSWORD=自行设置一个较长密码
   ```

   Railway 会自动注入 `PORT`，不要把它改成固定端口。若配置模型，再添加 `MODEL_BASE_URL`、`MODEL_NAME`、`MODEL_API_KEY`。

6. 生成 Railway Domain，得到类似 `https://xxx.up.railway.app` 的地址。手机直接打开这个地址即可；第一次会弹出访问密码框。
7. 电脑本地应用打开“设置 → 导出完整备份”，再在云端应用打开“设置 → 恢复备份”，即可迁移笔记、图片、日程、卡片和复习历史。若浏览器弹出 HTTP Basic 登录框，用户名可填写任意内容，密码填写 `APP_PASSWORD`。
8. 在华为浏览器菜单选择“添加到主屏幕”。以后电脑可以关闭。

## 费用与限制

Railway 的试用额度、持久化磁盘和流量政策会变化；持久化磁盘通常需要绑定支付方式或付费额度。该应用仍是个人单用户版本，没有账户系统；`APP_PASSWORD` 只提供整站访问保护。请定期从手机设置页导出备份。

## 不能采用的方案

- Vercel、Netlify 等普通静态托管：当前 SQLite 与上传图片需要持久化服务端磁盘。
- 仅使用局域网 IP：仍依赖电脑开机，不能满足手机独立使用。
- 没有 Volume 的临时云实例：重启或重新部署可能丢失本地数据库和图片。

本地预览仍可用 `npm start`，云端部署不会改动本地 `data`；迁移通过应用备份完成。
