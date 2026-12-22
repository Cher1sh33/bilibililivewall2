# LiveWall · B 站监控室

同时挂多个 B 站直播间的监控墙。输入主播 UID（或主页链接、直播间链接、b23.tv 短链、分享文案）即可添加。

- 窗口可拖动标题栏自由摆放，拖右下角调整大小
- 调音：选“听哪一路”，其余静音
- 画面调整：一键排成 1 / 2 / 3 列
- 暂停：断开该路播放器，不耗流量
- 全屏、最近观看、刷新页面后窗口布局保留
- 直达链接：`/?uid=123,456` 或 `/?room=789`

零依赖，需要 Node 18 或更高版本。

## 本地运行

```bash
node server.js
# 打开 http://localhost:3000
```

## 部署到 Render

1. 把 `server.js`、`index.html`、`package.json`、`README.md` 上传到一个 GitHub 仓库。
2. Render 里选 New → Web Service，连接该仓库。
3. Runtime 选 Node，Build Command 填 `npm install`，Start Command 填 `node server.js`。
4. 部署完成后访问 Render 给的网址。

## 说明

- 浏览器不能直接请求 B 站接口（跨域），由 `server.js` 代理，带 20 秒缓存和每 IP 每分钟 60 次限流。
- 使用 B 站未公开文档的接口（`getRoomInfoOld`、`Master/info`、`Room/get_info`），B 站可能随时调整。
- 云服务器 IP 有时会被 B 站风控拦截（-412），页面会提示，稍后重试或换部署地区。
- 播放器用 B 站的活动播放器页面内嵌。`muted=1` 静音参数是否被 B 站识别我没法离线验证；如果其他路仍有声音，用每个窗口的“暂停”键断开即可。
- 最多同时 9 路。Render 免费实例闲置会休眠，首次打开要等几十秒。
