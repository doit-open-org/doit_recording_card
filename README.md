# DOIT AI 录音卡 / 录音豆开发指南

![DOIT AI 录音设备](assets/recorder-card.png)

本项目提供 DOIT AI 录音卡、录音豆的移动端接入参考。开发者无需依赖厂商 SDK，即可通过 BLE 完成设备发现、绑定、录音控制和文件管理，并可通过设备 AP + WebSocket 实现高速文件传输。

本文面向 Android、iOS、React Native、Flutter 及其他移动客户端开发者，也可作为设备固件联调规范使用。

> 验证基线：BLE 协议 V3.1、Wi-Fi 协议 V2.1、测试固件 `T0.0.71`。不同硬件项目及固件可能存在差异，量产前必须使用目标硬件回归。

## 产品能力

- 离线录音，文件保存在设备本地
- App 开始、暂停、继续和结束录音
- 普通/电话场景，原声/降噪模式
- 隐蔽录音、录音灯和隐私设置
- 电量、存储容量、设备状态读取
- BLE 文件列表、下载、取消和删除
- 设备 AP + WebSocket 高速文件传输
- USB/U 盘模式和 BLE FOTA

## 开发资料

- [在线协议文档](https://s.apifox.cn/d6a80573-c637-4be0-92c3-862a86abffa3)
- [SDK 测试 App](https://www.pgyer.com/M0WYWw99)
- [DOIT 另一款录音产品参考](https://github.com/doit-open-org/doit_record)
- [协议实现](src/utils/protocol.js)
- [BLE 会话实现](src/services/recorderBleSession.js)

## 快速接入

1. 扫描 BLE，保存名称、MAC 和原始广播数据。
2. 连接设备，发现 `0x1910` 服务。
3. 订阅 `0x2BB0`，向 `0x2BB1` 写数据。
4. 完成 SSN、厂码、设备码和 token 两阶段握手。
5. 同步 UTC 时间和时区。
6. 读取状态、电量、容量和通用设置。
7. 开始录音并处理设备主动通知。
8. 默认用 BLE 管理文件；需要高速传输时开启设备 AP。

```mermaid
sequenceDiagram
    participant App
    participant Device
    App->>Device: BLE 连接并订阅 2BB0
    App->>Device: cmd=1, app_verify=0
    Device-->>App: cmd=2, SSN/版本/绑定状态
    App->>App: 计算两字节鉴权码
    App->>Device: cmd=1, app_verify=1, token, auth code
    Device-->>App: cmd=1, 握手结果
    App->>Device: cmd=4, UTC 时间和时区
    App->>Device: cmd=3/6/8/9
    Device-->>App: 状态/容量/设置/电量
```

## 字节约定

- 多字节整数全部为小端序。
- `uint16` 为 2 字节，`uint32` 为 4 字节。
- 字符串使用 UTF-8；定长字符串不足部分补 `0x00`。
- `session_id` 通常是秒级时间戳，应按无符号 32 位整数处理。

BLE 指令通用格式：

```text
+0  data_type  uint8    固定 0x01
+1  command    uint16   小端命令号
+3  payload    bytes    命令负载
```

例如读取状态 `cmd=3`：`01 03 00`。

## BLE 广播

设备处于广播态时等待 App 连接，连接后进入连接态，同时只允许一个 App 连接。

| 产品 | 名称示例 | 两字符设备码 |
|---|---|---|
| 录音卡 | `rec-demo-0515` | 名称末 4 位中的末 2 位：`15` |
| 录音豆 | `rec-demo` | 广播 SN 末 4 位中的末 2 位，例如 `...0511` 得到 `11` |

录音豆名称可能不包含 SN，因此扫描时必须保留 Manufacturer Specific Data。

厂商广播采用 `Length + Type(0xFF)` AD 结构，业务数据为：

| 字段 | 长度 | 说明 |
|---|---:|---|
| BLE vendor | 1 | Nordic 常见 `0x59`，MTK 常见 `0x46` |
| project_length | 1 | 项目号长度 |
| project_code | N | 例如 `T240` |
| version_length | 1 | 版本字段长度 |
| firmware_version | N | 固件版本 |
| sn_length | 1 | 当前通常为 16 |
| sn | N | ASCII SN，例如 `S01511ECMK000511` |
| bind_state | 1 | `0` 未绑定，`1` 已绑定 |
| protocol_version | 2 | 小端 BLE 协议版本 |

必须按长度移动游标，不要写死示例偏移。

## BLE GATT

| 用途 | UUID | 属性/方向 |
|---|---|---|
| 主服务 | `00001910-0000-1000-8000-00805f9b34fb` | Primary |
| 设备到 App | `00002bb0-0000-1000-8000-00805f9b34fb` | Notify |
| App 到设备 | `00002bb1-0000-1000-8000-00805f9b34fb` | Write / Write No Response |
| 标准电池 | `0000180f-0000-1000-8000-00805f9b34fb` | 可选 |

建议请求 MTU `247`。服务发现且 Notify 真正启用后再握手。连接状态 `3` 是“正在连接”，不能当作断开。通知可能快速连续到达，应以 `command + session_id/uid` 匹配请求。

## 绑定与鉴权

### 第一阶段

Android 首次握手固定为：

```text
01 01 00 02 01 00
```

负载是 `app_type:u8`（`1=iOS, 2=Android`）、`ble_version:u8`（当前 `1`）、`app_verify:u8`（首次为 `0`）。

设备返回 `cmd=2`：

```text
ssn                 char[56]
fw_version_flag     char       T=测试版，V=正式版
fw_version_value    uint8[3]   [71,0,0] 表示 T0.0.71
bound               uint8      0=未绑定，1=已绑定
```

兼容提示：部分 `T0.0.71` 固件把该回复的原始命令号写成 `1`。当负载至少 61 字节且符合身份结构时，应兼容解析为身份回复。

### 鉴权码

输入为两个 ASCII 字符的厂码和设备码。当前 `rec-demo` 产品厂码为 `83`。

```c
static char map_char(uint8_t value) {
    uint8_t code = value % 62;
    if (code < 10) return '0' + code;
    if (code < 36) return 'A' + code - 10;
    return 'a' + code - 36;
}

void auth_code(const char company[2], const char device[2], char out[2]) {
    uint8_t xor1 = company[0] ^ device[1];
    uint8_t xor2 = company[1] ^ device[0];
    uint16_t value = (xor1 * 17u + xor2 * 7u) % 0xFFFFu;
    out[0] = map_char((value >> 8) & 0xFF);
    out[1] = map_char(value & 0xFF);
}
```

| 示例 | 厂码 | 设备码 | 鉴权码 |
|---|---|---|---|
| `rec-demo-0515` | `83` | `15` | `0n` |
| SN 末尾 `0511` 的 `rec-demo` | `83` | `11` | `0h` |

### 第二阶段

每台设备生成并持久化一个 16 字节字母数字 token：

```text
data_type           u8       0x01
command             u16      0x0001
app_type            u8       1=iOS, 2=Android
ble_version         u8       0x01
app_verify          u8       0x01
token               char[16]
auth_code           char[2]
reserved            byte[7]  全 0
name_length         u8       0x04
name                char[4]  "note"
```

回复 `result`：`0` 成功、`1` token 不匹配、`2` 正在录音、`3` 用户拒绝、`4` 需要 App 校验、`5` 厂码失败；其后为 `protocol_version:u16, timezone:i8, mic_mode:u8, mic_gain:u8, adc_gain:u8`。

token 是绑定凭证，App 重启后必须复用。不要在日志中输出 token、SSN 或设备密钥。

## BLE 命令表

| cmd | 功能 | 请求负载 | 主要回复 |
|---:|---|---|---|
| 1/2 | 握手/SSN | 见上文 | 见上文 |
| 3 | 状态 | 无 | `state:u32, udisk, privacy, key, mic_mode, usb` |
| 4 | 时间同步 | `timestamp:u32, timezone:i8` | 时间及埋点状态 |
| 5 | 解绑 | `erase_user_data:u8` | 清 token 并断开，通常不回复 |
| 6 | 容量 | 无 | `total_kb:u32, free_kb:u32, bytes_per_second:u32, full:u8` |
| 7 | 默认密码 | 无 | 3 字节密码 |
| 8 | 通用设置 | 见下文 | 当前设置 |
| 9 | 电量 | 无 | `charging:u8, level:u8` |
| 10/16/17 | 开/关/查询 Wi-Fi | 无 | 状态字节 |
| 11 | 按键变化 | - | `status:u8` |
| 12 | USB/U 盘 | `enable:u8` | `result, config, enabled` |
| 13 | 通用信息 | 无 | Wi-Fi MAC + 保留字段 |
| 20/21/22/23 | 录音控制 | 见下文 | 录音状态/文件结果 |
| 26 | 文件列表 | `uid, start_session, only_one` | 分页文件条目 |
| 28/29/30/31 | 同步/停止/删除 | 见文件章节 | 状态与文件数据 |
| 33/34 | 录音灯结果 | 见兼容说明 | `status:u8` |
| 50/51/52 | FOTA | 见在线文档 | 分段升级 |
| 102/103/104 | 恢复出厂/隐私/清空 | 按命令定义 | 结果状态 |
| 110 | 心跳 | - | 固件定义数据 |

状态 `state`：`0x0001` 空闲、`0x0002` 录音暂停、`0x1003` 录音中、`0x0004` 播放中、`0x2001` USB、`0x2002` Wi-Fi、`0x2003` FOTA、`0x2004` 工厂测试。

时间同步使用 UTC 秒级 Unix 时间戳，`timezone` 是小时偏移，北京时间为 `8`。

### 通用设置 cmd=8

读取只发送 `action=1`。写入负载：

```text
action:u8=2
rec_secret:u8       0=普通，1=隐蔽，2=超长
rec_scene:u8        0=未知，1=正常，2=电话
rec_mode:u8         0=原声，1=降噪；部分项目支持 2=超长
mic_gain:u8
adc_gain:u8
auto_shutdown:u16   分钟；0=禁用；常用 300
```

写入前先读取当前值，只改目标字段，避免覆盖增益和自动关机时间。

### 录音控制

开始 `cmd=20`：`rec_type:u8`（`1` 普通，`2` 同传）、`scene:u8`（`1` 正常、`2` 电话、`3` 采访、`4` 演讲、`5` 备忘、`6` 音乐、`7` HiRes）、`session_id:u32`（新录音为 0）。

开始、暂停、继续回复：

```text
session_id:u32 + scene:u8 + start:u32 + result:u8
```

开始结果：`0` 成功、`1` 存储满、`2` U 盘模式、`3` 硬件错误、`4` 已录音、`5` Wi-Fi 模式、`6` 已停止、`10` 未知错误。

结束 `cmd=23` 回复：`session_id:u32, stop_source:u8, file_exists:u8, file_size:u32`。

### 录音灯兼容

BLE V3.1 定义读取请求 `cmd=24`、回复 `33`；设置请求 `cmd=25`、回复 `34`。`T0.0.71` 参考实现还存在直接用 `33/34` 请求的行为。固件建议兼容 `24/33` 读取及 `25/34` 设置，App 始终按 `33/34` 接收结果。

## BLE 文件管理

### 文件列表 cmd=26

请求：`uid:u32 + start_session:u32 + only_one:u8`。

回复头：`uid:u32 + count:u16 + current:u16`，其后每条 10 字节：

```text
session_id:u32 + file_size:u32 + attribute:u16
```

`attribute=1` 普通录音，`2` 电话录音。每帧最多 7 条，设备会主动发送后续页；App 用相同 `uid` 聚合到 `count`。录音中可能返回当前录音通知，U 盘模式可能不响应。

### 文件同步 cmd=28

请求：

```text
session_id:u32 + start:u32 + end:u32 + no_ogg_header:u8(通常为0)
```

回复：`session_id:u32 + file_status:u8`。状态 `0` 正常、`1` 文件系统错误、`2` 不存在、`3` 中断、`4` 正在录音且请求其他文件。其他值为固件扩展错误，应立即停止，不能继续等待数据。

状态为 0 后，设备发送：

```text
data_type:u8=0x02 + session_id:u32 + offset:u32 + packet_size:u16 + data[N]
```

按 `offset` 写入，不要依赖通知顺序。设备传完后发送空包及 `cmd=29 + session_id:u32 + crc:u16`；当前固件 CRC 通常为 `0xFFFF`。App 发送空 `cmd=29` 停止同步，设备以 `cmd=30` 确认。删除为 App `cmd=30 + session_id`，设备 `cmd=31 + session_id + result`。

## Wi-Fi 高速传输

设备默认关闭 Wi-Fi。App 应先启动监听，再经 BLE `cmd=10` 开启 AP；手机连接热点后，App 作为 WebSocket Server，设备作为 Client。参考端口为 `8081`，Wi-Fi 使用 BLE 绑定阶段的同一 token。开启 AP 后 BLE 不应主动断开，部分项目仍用 BLE 下发文件范围。

当前兼容规则：名称未含 SN 后缀时，SSID 可为 `<deviceName>-<SN末4位>`，例如 `rec-demo-0511`；密码通常取 SN 末 8 位。量产固件应以项目配置为准，不要写死测试凭据。

### WebSocket PDU

```text
+0  pdu_size      uint24 LE   包总长度
+3  version       uint8       当前为 1
+4  command       uint16 LE
+6  json_length   uint16 LE
+8  json_data     UTF-8 JSON，可选
    binary_data   剩余字节，可选
```

必须按 `pdu_size` 处理粘包和拆包。

| cmd | 方向/用途 |
|---:|---|
| 0 | 通用错误：`{"status":code}` |
| 1 | App 请求 `token/stamp`；设备回复 `status` |
| 2 | 设备 Hello；部分版本携带 SN 的 MD5 token |
| 3 | 设备心跳 `charging/volume/voltage`，App 空包应答 |
| 4 | App 关闭 Wi-Fi：`{"status":1}` |
| 11 | 文件列表扩展：`uid/start/single` + 10 字节条目 |
| 12 | 文件请求/状态：`session/scene/start/end` 或 `session/status` |
| 13 | 文件数据：`session/offset/length/last` + binary |
| 14 | 删除文件：`session/scene` |
| 15 | 停止文件传输：`session/scene` |

Wi-Fi V2.1 错误码：`0` 正常、`1` 未知、`2` 版本错误、`3` 未知命令、`4` token 错误、`5` JSON 错误、`6` 协议不支持、`7` 参数错误、`8` 文件不存在、`9` 指令顺序错误、`10` 文件读取错误。

部分项目使用 BLE `cmd=128` 触发 Wi-Fi 数据：

```text
01 + command:u16(0x0080) + session_id:u32 + start:u32 + end:u32 + 00
```

设备回复相同命令及 `session_id:u32 + status:u8`，内容仍走 WebSocket `cmd=13`。同一文件不要并发使用 BLE `128` 和 WebSocket `12`。

`cmd=13` 示例：

```json
{"session":1789008513,"offset":0,"length":4096,"last":0}
```

JSON 后紧跟 `length` 字节。校验 session、范围和实际二进制长度，重复区间不能重复计入进度。失败、取消或换文件时发送 `cmd=15`，清理设备任务后再继续。

## 文件格式

设备原始文件为 `.avo`，当前产品通常包含分包 Opus，不是标准播放器文件。推荐：

```text
.avo -> 校验长度 -> 封装 Ogg/Opus (.ogg) -> 按需转码 AAC-LC (.m4a)
```

- `.ogg` 适合 App 内播放，AVO 到 OGG 通常不需重编码。
- `.m4a` 的 Android、iOS 和分享渠道兼容性更好，推荐作为导出格式。
- 不能只改扩展名；需生成 Ogg 页、Opus 头和 CRC。
- 大文件应流式处理，避免一次加载进 JS/Dart 内存。

## FOTA 概要

App 以 `cmd=50` 开始，设备用 `cmd=52` 请求 `[start,end)`，App 使用 `data_type=3 + offset:u32 + size:u16 + data` 发送分段，退出/完成使用 `cmd=51`。综合包可能同时含 Wi-Fi 和 BLE 固件，必须按在线文档拆包并校验版本、大小和 CRC。

## 实现建议

- BLE 操作串行化，一次只发一条需响应的控制命令。
- 写入前确认服务/特征存在，不只依据系统“已连接”。
- Notify 就绪后握手，首次连接应等待 `connecting` 完成。
- 使用命令号、`uid` 或 `session_id` 匹配响应并设置超时。
- Wi-Fi 与 BLE 可并行工作，不要因切 AP 就清除 BLE 会话。
- 文件失败时先停止设备任务，再开始下一条。
- token、SN 和密钥必须脱敏；危险操作必须二次确认。

## 联调检查表

- [ ] 广播可解析项目号、版本、SN、绑定状态和协议版本
- [ ] 录音卡及固定名录音豆均能得到正确设备码
- [ ] iOS/Android 首次握手成功，重启后复用 token
- [ ] 录音控制及设备按键主动通知完整
- [ ] 错误状态能正确展示
- [ ] 文件列表超过 7 条时可完整聚合
- [ ] BLE 下载支持 offset、重复包和断点恢复
- [ ] 设备 AP 无互联网时 socket 路由仍正常
- [ ] WebSocket 可处理粘包、拆包、心跳和重连
- [ ] 文件失败/取消后设备任务已清理
- [ ] AVO 完整后才转换 OGG/M4A
- [ ] OTA 失败后设备可恢复

## 已知兼容事项

- `T0.0.71` 身份回复可能使用原始 `cmd=1`。
- `rec-demo` 名称不带 SN，必须读取广播。
- 录音灯请求命令号存在固件差异。
- Wi-Fi 公共文档只覆盖基础命令，`11~15` 是项目扩展。
- `cmd=104` 风险高，当前固件可能不真正执行。
- 文件状态只正式定义到 `0~4`，其他值必须保留原码并停止任务。

## 验证

无需编译 Android 即可运行协议测试：

```powershell
npm test
```

## 联系方式

- Email: `lihonggang@doit.am`
- YouTube: [DOIT 产品演示](https://youtu.be/hPDQxNm4Gzo)
