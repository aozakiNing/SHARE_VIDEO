# 同幕 Share Video

独立的小型私人放映厅。Go 提供静态页面和 WebSocket 信令，前端为原生 JavaScript。无需数据库、Node 构建或 ChatKit 账号。

## 启动

在项目目录使用 Go 1.25.11 或以上版本执行：

```sh
go mod download
go run . -listen 127.0.0.1:8092
```

Windows 启动包解压后，在包含 public 的目录运行 share-video.exe。Linux amd64 启动包执行 chmod +x share-video 再执行 ./share-video。浏览器访问 http://localhost:8092 。本机测试可用两个浏览器窗口，放映人创建房间，复制邀请链接给观众。独立版支持本地 MP4、WebM 和 HTTPS 视频直链，屏幕共享在 ChatKit 原通话面板使用。

## 部署

前后端同源时保留默认信令地址即可。生产环境请将独立域名的 HTTPS 根路径和 WebSocket 反代到 127.0.0.1:8092。在已配置 TLS 的 Nginx server 块内加入以下内容。

```nginx
location / {
    proxy_pass http://127.0.0.1:8092;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 90s;
}
```

前端也可把 public 目录单独部署到 HTTPS 站点根路径。服务端执行 ./share-video -origin https://ui.example.org 允许指定前端来源，前端填 wss://signal.example.org/ws。HTTPS 页面不能使用明文 ws。不能直接双击 HTML 或使用普通局域网 HTTP 地址接收 P2P 视频。

## 运行边界

- 适合可信好友。建议使用访问控制、连接限速和 TLS。默认无用户认证，房间码相当于邀请凭据，反代访问日志可能记录房间码和昵称。
- 放映人保持在线，浏览器必须支持文件实际编码。使用默认 Google STUN，未配置 TURN 时受网络限制可能无法直连。需要时在 public/app.js 的 iceServers 配置自有 STUN 或短时 TURN 凭据。经 TURN 传输会产生中继流量。
- 放映人可授权一名观众拖动全房进度，选择「仅放映人」撤回。暂停、继续和停止归放映人。浏览器自动播放受限时点击播放。直链由观众各自访问，P2P 分块只用于本地文件。
- 每房最多 20 个连接，尚未做公网并发压测。实际可用人数取决于码率、参与者上行和网络连通性。首次观看请先用短片测试。

详见 [API.md](API.md)。运行 go test ./... 和 Node 22.18+ 的 node --test tests/*.test.mjs 可验证权限、节点互传及 Range 读取。浏览器联调时观察来自观众的流量、暂停状态下拖动、撤权后拖动回退、放映人离线后的房间状态。
