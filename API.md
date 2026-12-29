# 同幕 · 独立放映接口 v2 与旧版兼容说明

独立版与 ChatKit 共用浏览器引擎和播放消息。两者的登录、房间入口和状态推送方式不同。独立版前端应连接独立版信令服务。

## 独立版接入

浏览器打开部署好的前端，填写 ws://localhost:8092/ws 或 wss://watch.example.org/ws，输入昵称。房间码留空建房，填入 32 位小写十六进制码加入已有房间。邀请链接的片段包含 room 和 server，其他人打开后仍须确认服务器并输入昵称。只连接可信服务器。

WebSocket 握手使用 GET /ws?name=Alice 或 GET /ws?name=Bob&room=32位房间码。昵称需 URL 编码，去除两端空白后长度为 1 至 32 个字符。无效参数返回 HTTP 400，来源不匹配返回 403。连接存续期间使用 UTF-8 JSON 文本帧，每帧最多 65536 字节。服务端每 20 秒发送 Ping，60 秒内需要 Pong，浏览器自动应答。

建房者为放映人。服务端按连接分配整数 ID，禁止使用昵称作为授权凭据。每房默认不设固定人数上限，-max-members 可配置含放映人在内的上限，房间码是加入凭证，勿公开。无账号、持久化或断线身份恢复。放映人离开时清空放映并将房主交给当前 ID 最小者，最后一人离开时销毁房间。被授权人退出时立即清除授权。

### 独立版 v2

新前端使用 `/ws?v=2&name=Alice` 建房，加入时再传 room。连接仍绑定单个房间。协议只在本仓库独立版生效。原 ChatKit 项目不自动获得这些功能。请将前后端一起更新，旧客户端无法解码签名分块和同片模式。

- welcome 新增 capacity（0 表示不设上限）及 ice_servers。初始 room 包含 server_ms 和完整 users，每名成员有 slot，使用 v2 的成员有 v2=true。每 30 秒发送 `{"type":"clock"}`，收到 clock 后用 server_ms 减去本地收发时间中点估算时差。
- member 增量包含 owner_id，以及 joined 成员对象或 left 成员 ID。退出时可能附带 moved 成员对象，用它更新空位。按照 slot 排序构造媒体拓扑。旧房主离开清空播放，被授权者离开清空 controller_id。播放变动单独发送 playback，带 owner_id 和 now_playing。
- 发送 `{"type":"chat","text":"晚上好"}`，服务端向 v2 成员广播 text 和真实 from_user_id。去除首尾空白后限 1 至 200 字，每连接每秒最多一条，服务端不保存聊天历史。
- 独立版首次播放 p2p: URL 时附加 verify_key（未压缩 P-256 公钥的标准 Base64）。可选 prebuffer=true 表示初始暂停。放映端为每次放映生成新密钥，私钥留在本机。仅同步进度使用 `sync:放映人ID:64位十六进制采样摘要:字节数:扩展名`，起始暂停。采样为文件开头、中部、末尾各最多 65536 字节依次拼接的 SHA-256，精确定义见 public/swarm/media.js。
- 放映人共享字幕时发送 `{"type":"subtitle","event":"put","url":"当前地址","title":"中文","part":0,"data":"WEBVTT\n\n…","final":true}`。分片序号从零递增，每片最多 32000 字节，最多 70 片，每条字幕不超过 512 KiB，每场最多 8 条。服务端只广播 subtitles 的 tracks 数组（id、name），中途入场从 now_playing.tracks 取得列表。选择时发送 `{"type":"subtitle","event":"get","url":"当前地址","track":1}`，仅请求方收到带有 track、part、data、final 的 subtitle 帧。个人字幕没有网络协议。
- 信令帧仍为 watch-signal。两名成员组成一组，按广度优先排列为二叉树，组内及相邻父子组两两连接。第一组按块轮流从源获取，其他组按块和组序选择父组中的一个上游。优先使用邻居缓存。观众最多七条媒体连接，源端最多两条。网络不可达时会尝试替代路径，无强制服务器视频回源。
- 有序可靠的数据通道标签为 swarm-v2，每块 65536 字节，每个二进制帧格式同 v1。控制消息有 have、get、miss，pull 表示允许向上游请求尚未缓存的块，via 请求另一名首层节点代为从源获取。放映人签名输入是 UTF-8 编码的 `url + "/" + 块号 + "/"` 后接块字节。先发送 `["proof",块号,签名]`，再发送数据。签名为 Web Crypto ECDSA P-256 / SHA-256 的 64 字节结果，经标准 Base64 编码。观众验签通过才缓存和转发，原签名随块转发。信令服务仍是会话公钥的信任来源。
- public/swarm/proof.js 的 createSigner(url) 返回带 publicKey 的签名器，将其作为 Screening 的 proof 参数。观众使用 createVerifier(url, state.verify_key)。update 的成员要包含 slot 和 v2。uploadKbps 为每个浏览器发送视频分块的总限速，0 表示不限，缓存至多 384 块（约 24 MiB）。Service Worker 顺序预读四块。

### 准备大厅与自适应放映

- 新版首次建播发送 prebuffer=true。服务端设 preparing=true、paused=true。准备期间每位用户按实际进度发送 `{"type":"buffered","url":"当前地址","seek_id":0,"percent":50}`，percent 为 0 到 100 的整数，seek_id 初始为 0，每次拖动递增。服务端按约 350 毫秒窗口合并广播 buffered，包含 buffers（成员 ID 对应百分比）、countdown（服务器毫秒时间戳，0 表示没有倒计时）和 manual。
- 放映人发送 `{"type":"countdown","url":"当前地址","prebuffer":false}` 切换到手动开播，true 恢复自动。放映人就绪、至少有一名 v2 观众且至少九成 v2 观众就绪时自动倒计时三秒。放映人随时可用 play 提前开始。开始后准备状态和进度表清除。
- 自适应放映 URL 使用 p2p 方案和 svpack 扩展名，首次播放附带 source_kbps，0 表示未限速。源端的 Web Crypto 签名和 WebRTC 分块与 MP4 相同。文件以四字节小端无符号整数表示后续 UTF-8 JSON 索引字节数，索引之后按档位依次存放全部初始化段，再逐档存放连续媒体段。索引包含 version=1、audio、durations（秒）及 levels，后者每项给出 kbps、init 字节数、sizes 分段字节数。详见 pack.go。
- 请求下一段前观众发送 `{"type":"quality","url":"当前地址","segment":3,"level":1}`。段号与档位都从 0 开始。服务器用最近 18 秒的建议档位排序后取下标 floor(人数 / 10)，返回相同字段的 quality 消息。最近 32 个分段的选择会复用，跳播时重置。协调服务不接收视频数据。

### 服务端推送

连接成功后先收到 welcome，再收到 room。不带 v=2 的旧客户端继续接收全量 room。未放映时 now_playing 为 null。

```json
{"type":"welcome","id":1,"room":"11111111111111111111111111111111"}
{"type":"room","owner_id":1,"users":[{"id":1,"nickname":"Alice"},{"id":2,"nickname":"Bob"}],"now_playing":{"url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","title":"film.mp4","source_id":1,"controller_id":0,"offset_seconds":0,"started_at":"2026-12-28T12:00:00Z","paused":false}}
```

播放位置按秒计算。暂停时取 offset_seconds，播放时加上当前时间减去 started_at 的秒数。时间字段使用 RFC 3339，客户端与服务器需要校时。房间内只保留一部视频的状态。

拒绝操作时仅向请求方返回 {"type":"error","message":"权限不足或请求无效"}，不会修改房间。不存在或已满的房间返回 error 后断开。无效 JSON、消息过大或超时会断开连接。重新加入后使用新的 welcome 和 room 恢复状态。

### 客户端播放指令

每次发送一条 JSON 消息。下面沿用 v1 格式，v2 发起本地播放时另需上面的 verify_key。以下例子按顺序演示建播、授权、拖动、撤权、暂停、继续和停止。所有人使用同一个当前 url。独立版换片前先停止。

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

### WebRTC 信令（旧版示例）

```json
{"type":"watch-signal","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","to_user_id":2,"kind":"hello"}
{"type":"watch-signal","url":"p2p:1:0123456789abcdef0123456789abcdef:7340032:mp4","from_user_id":1,"kind":"hello","payload":null}
```

第一行发给服务端，第二行是接收者看到的消息。服务端校验当前源和房间，填充真实 from_user_id，定向转发。payload 最大 32768 字节。hello 发起发现，ID 较小者创建有序可靠的 swarm-v1 数据通道。offer 和 answer 的 payload 为 RTCSessionDescriptionInit，ice 为 RTCIceCandidateInit，bye 释放连接。仅向已参与的节点发起媒体传输。服务端不记录视频内容。

## ChatKit 接入差异

使用原有登录和 /api/ws 入房协议，复用已有同房用户列表、STUN 配置和 enable_video 开关。首次发起放映的连接为放映人，连接退出结束放映。joined.now_playing 为初始状态，后续直接接收 type=video 的扁平状态，包含 event、room_id、by、time 和上述播放字段。event=stop 清空播放器。grant 和 seek 必须携带当前视频 URL。原有 pause、stop 可省略 URL。URL 最多 500 字节，标题最多 200 字节。越权操作返回 error，code 为 watch_forbidden。嵌入页面无法由外层精确控制进度，屏幕共享沿用通话模块。观众需点击加入 P2P 放映。

## 不传 proof 的旧版引擎接口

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

每块 131072 字节，尾块可短。文本控制帧采用 JSON 数组，索引从 0 起。["hash",i] 向源请求摘要，["digest",i,hex] 为源返回的 SHA-256 小写十六进制摘要，["get",i] 请求内容，["have",i] 公告已验块，["miss",i] 表示缓存已淘汰。二进制帧前 8 字节依次为大端 uint32 块号和块内偏移，后接至多 12288 字节。观众验证摘要后才缓存和转发。可用缓存上限约 48 MiB，另有最多 64 个在途块。预读 4 块，按同伴响应时间和排队数选源，紧急块优先，缺块或校验失败回源。全连接适合小房间。

Service Worker 只处理同源 /__swarm/{随机令牌}/{字节数}.{扩展名} 的 video 请求，通过 MessageChannel 向当前客户端取块，支持单段 HTTP Range、206 和 416。此路径无需部署视频 HTTP 接口。浏览器需原生支持具体音视频编码。
