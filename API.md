# 同幕 · P2P 放映接口 v1

独立版与 ChatKit 共用浏览器引擎和播放消息。两者的登录、房间入口和状态推送方式不同。独立版前端应连接独立版信令服务。

## 独立版接入

浏览器打开部署好的前端，填写 ws://localhost:8092/ws 或 wss://watch.example.org/ws，输入昵称。房间码留空建房，填入 32 位小写十六进制码加入已有房间。邀请链接的片段包含 room 和 server，其他人打开后仍须确认服务器并输入昵称。只连接可信服务器。

WebSocket 握手使用 GET /ws?name=Alice 或 GET /ws?name=Bob&room=32位房间码。昵称需 URL 编码，去除两端空白后长度为 1 至 32 个字符。无效参数返回 HTTP 400，来源不匹配返回 403。连接存续期间使用 UTF-8 JSON 文本帧，每帧最多 65536 字节。服务端每 20 秒发送 Ping，60 秒内需要 Pong，浏览器自动应答。

建房者为放映人。服务端按连接分配整数 ID，禁止使用昵称作为授权凭据。每房最多 20 个连接，房间码是加入凭证，勿公开。无账号、持久化或断线身份恢复。放映人离开时清空放映并将房主交给当前 ID 最小者，最后一人离开时销毁房间。被授权人退出时立即清除授权。

### 服务端推送

连接成功后先收到 welcome，再收到 room。成员变化和每次成功的播放操作均推送全量 room。未放映时 now_playing 为 null。

```json
{"type":"welcome","id":1,"room":"11111111111111111111111111111111"}
{"type":"room","owner_id":1,"users":[{"id":1,"nickname":"Alice"},{"id":2,"nickname":"Bob"}],"now_playing":{"url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","title":"film.mp4","source_id":1,"controller_id":0,"offset_seconds":0,"started_at":"2026-12-28T12:00:00Z","paused":false}}
```

播放位置按秒计算。暂停时取 offset_seconds，播放时加上当前时间减去 started_at 的秒数。时间字段使用 RFC 3339，客户端与服务器需要校时。房间内只保留一部视频的状态。

拒绝操作时仅向请求方返回 {"type":"error","message":"权限不足或请求无效"}，不会修改房间。不存在或已满的房间返回 error 后断开。无效 JSON、消息过大或超时会断开连接。重新加入后使用新的 welcome 和 room 恢复状态。

### 客户端播放指令

每次发送一条 JSON 消息。以下例子按顺序演示建播、授权、拖动、撤权、暂停、继续和停止。所有人使用同一个当前 url。独立版换片前先停止。

```json
{"type":"video","event":"play","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","title":"film.mp4"}
{"type":"video","event":"grant","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","to_user_id":2}
{"type":"video","event":"seek","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","offset_seconds":90.5}
{"type":"video","event":"grant","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","to_user_id":0}
{"type":"video","event":"pause","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4"}
{"type":"video","event":"play","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4"}
{"type":"video","event":"stop","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4"}
```

| event | 允许发送者 | 参数和效果 |
| --- | --- | --- |
| play | 放映人 | 首次创建或恢复。独立版标题最多 512 字节，URL 最多 2048 字节 |
| grant | 放映人 | to_user_id 为同房其他在线用户 ID，覆盖原授权。0 表示撤销 |
| seek | 放映人、当前获授权者 | offset_seconds 为 0 至 604800 的绝对秒数，保留暂停状态。服务端不读取文件时长 |
| pause | 放映人 | 固定当前进度 |
| stop | 放映人 | 清空视频与授权，销毁客户端连接和缓存 |

本地 URL 为 p2p:放映人ID:随机32位小写十六进制会话ID:十进制字节数:扩展名，字节数为 1 至 15 位正整数，支持 mp4、webm。每次新放映须生成新 ID。网络地址使用 HTTPS 直链，每位观众自行访问源站。直链需要可供各端访问，不要使用含私密令牌的地址。

权限限制作用于全房状态。页面会把未授权的本地拖动拉回同步位置。参与者可以自行修改客户端或保存已接收的字节，本协议不提供防复制功能。

### WebRTC 信令

```json
{"type":"watch-signal","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","to_user_id":2,"kind":"hello"}
{"type":"watch-signal","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","from_user_id":1,"kind":"hello","payload":null}
```

第一行发给服务端，第二行是接收者看到的消息。服务端校验当前源和房间，填充真实 from_user_id，定向转发。payload 最大 32768 字节。hello 发起发现，ID 较小者创建有序可靠的 swarm-v1 数据通道。offer 和 answer 的 payload 为 RTCSessionDescriptionInit，ice 为 RTCIceCandidateInit，bye 释放连接。仅向已参与的节点发起媒体传输。服务端不记录视频内容。

## ChatKit 接入差异

使用原有登录和 /api/ws 入房协议，复用已有同房用户列表、STUN 配置和 enable_video 开关。首次发起放映的连接为放映人，连接退出结束放映。joined.now_playing 为初始状态，后续直接接收 type=video 的扁平状态，包含 event、room_id、by、time 和上述播放字段。event=stop 清空播放器。grant 和 seek 必须携带当前视频 URL。原有 pause、stop 可省略 URL。URL 最多 500 字节，标题最多 200 字节。越权操作返回 error，code 为 watch_forbidden。嵌入页面无法由外层精确控制进度，屏幕共享沿用通话模块。观众需点击加入 P2P 放映。

## 独立引擎接口

代码位于独立版 public/swarm 或 ChatKit 的 web/src/swarm，浏览器原生 ES 模块，无 React 依赖。将 swarm-worker.js 发布到同源根目录，以 HTTPS 或 localhost 打开。若已有根作用域 Service Worker，应将媒体路由合并后再接入。

```js
import { Screening } from './swarm/Screening.js'
import { fileURL } from './swarm/media.js'

// 放映人从文件选择器获得 file，保留该 File 对象至放映结束
const url = fileURL(id, file)
send({ type: 'video', event: 'play', url, title: file.name })

// 各参与端收到状态后各自创建。仅放映人传 file
const player = new Screening({
  video: document.querySelector('video'), id, url: state.url,
  file: state.source_id === id ? file : undefined,
  config: { iceServers }, send, report: console.warn
})
player.update(state, users, true)
player.receive(signalMessage)
player.command('grant', { to_user_id: 2 })
player.command('seek', { offset_seconds: 90.5 })
player.close()
```

send 接收普通对象，由宿主序列化发送。每次用户列表或状态变化调用 update，users 为含整数 id 的对象数组。第三个参数控制周期校准。watch-signal 交给 receive。换源、退出时调用 close，再为新源创建实例。统计在 player.engine.stats，sent、received、relayed 单位为字节，relayed 是从其他观众收到的有效数据量。

### 数据通道与本地播放

每块 131072 字节，尾块可短。文本控制帧采用 JSON 数组，索引从 0 起。["hash",i] 向源请求摘要，["digest",i,hex] 为源返回的 SHA-256 小写十六进制摘要，["get",i] 请求内容，["have",i] 公告已验块，["miss",i] 表示缓存已淘汰。二进制帧前 8 字节依次为大端 uint32 块号和块内偏移，后接至多 12288 字节。观众验证摘要后才缓存和转发。可用缓存上限约 48 MiB，另有最多 64 个在途块。预读 12 块，按同伴响应时间和排队数选源，紧急块优先，缺块或校验失败回源。全连接适合小房间。

Service Worker 只处理同源 /__swarm/{随机令牌}/{字节数}.{扩展名} 的 video 请求，通过 MessageChannel 向当前客户端取块，支持单段 HTTP Range、206 和 416。此路径无需部署视频 HTTP 接口。浏览器需原生支持具体音视频编码。
