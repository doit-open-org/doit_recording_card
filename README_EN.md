# DOIT AI Recorder Card / Recorder Bean Development Guide

![DOIT AI Recording Device](assets/recorder-card.png)

This project provides a mobile integration reference for the DOIT AI Recorder Card and Recorder Bean. Developers can implement device discovery, binding, recording control, and file management over BLE without depending on the vendor SDK. High-speed file transfer is also available through the device AP and WebSocket.

This guide is intended for Android, iOS, React Native, Flutter, and other mobile client developers. It can also be used as a device firmware integration specification.

> Validation baseline: BLE Protocol V3.1, Wi-Fi Protocol V2.1, and test firmware `T0.0.71`. Behavior may vary between hardware projects and firmware versions. Always run regression tests on the target production hardware.

## Capabilities

- Offline recording with files stored locally on the device
- Start, pause, resume, and stop recording from the app
- Normal/phone recording scenes and original/noise-reduction modes
- Discreet recording, recording indicator, and privacy settings
- Battery, storage capacity, and device status queries
- BLE file listing, download, cancellation, and deletion
- High-speed transfer through the device AP and WebSocket
- USB mass-storage mode and BLE FOTA

## Development Resources

- [Online protocol documentation](https://s.apifox.cn/d6a80573-c637-4be0-92c3-862a86abffa3)
- [SDK test app](https://www.pgyer.com/M0WYWw99)
- [Another DOIT recording product reference](https://github.com/doit-open-org/doit_record)
- [Protocol implementation](src/utils/protocol.js)
- [BLE session implementation](src/services/recorderBleSession.js)

## Quick Start

1. Scan for BLE devices and retain the name, MAC address, and raw advertising data.
2. Connect to the device and discover service `0x1910`.
3. Subscribe to `0x2BB0` and write data to `0x2BB1`.
4. Complete the two-stage handshake using the SSN, manufacturer code, device code, and token.
5. Synchronize UTC time and the time-zone offset.
6. Read device status, battery level, storage capacity, and general settings.
7. Start recording and handle unsolicited device notifications.
8. Manage files over BLE by default. Enable the device AP when high-speed transfer is required.

```mermaid
sequenceDiagram
    participant App
    participant Device
    App->>Device: Connect over BLE and subscribe to 2BB0
    App->>Device: cmd=1, app_verify=0
    Device-->>App: cmd=2, SSN/version/binding state
    App->>App: Calculate the two-byte authentication code
    App->>Device: cmd=1, app_verify=1, token, auth code
    Device-->>App: cmd=1, handshake result
    App->>Device: cmd=4, UTC time and time zone
    App->>Device: cmd=3/6/8/9
    Device-->>App: Status/capacity/settings/battery
```

## Byte Conventions

- All multibyte integers use little-endian byte order.
- `uint16` occupies 2 bytes and `uint32` occupies 4 bytes.
- Strings use UTF-8. Fixed-length strings are padded with `0x00`.
- `session_id` is usually a Unix timestamp in seconds and should be handled as an unsigned 32-bit integer.

General BLE command format:

```text
+0  data_type  uint8    Fixed value 0x01
+1  command    uint16   Little-endian command ID
+3  payload    bytes    Command payload
```

For example, read device status with `cmd=3`: `01 03 00`.

## BLE Advertising

The device waits for an app connection while in advertising state. It enters connected state after a connection is established and allows only one app connection at a time.

| Product | Example name | Two-character device code |
|---|---|---|
| Recorder Card | `rec-demo-0515` | Last two digits of the final four name characters: `15` |
| Recorder Bean | `rec-demo` | Last two digits of the final four advertising SN characters; for example, `...0511` gives `11` |

The Recorder Bean name may not contain its SN. The app must therefore retain Manufacturer Specific Data while scanning.

The manufacturer payload uses a `Length + Type (0xFF)` AD structure. Its application data is:

| Field | Length | Description |
|---|---:|---|
| BLE vendor | 1 | Common values: Nordic `0x59`, MTK `0x46` |
| project_length | 1 | Project-code length |
| project_code | N | For example, `T240` |
| version_length | 1 | Firmware-version field length |
| firmware_version | N | Firmware version |
| sn_length | 1 | Usually 16 in current devices |
| sn | N | ASCII SN, for example `S01511ECMK000511` |
| bind_state | 1 | `0` unbound, `1` bound |
| protocol_version | 2 | Little-endian BLE protocol version |

Advance the cursor using each length field. Do not hard-code the example offsets.

## BLE GATT

| Purpose | UUID | Property/direction |
|---|---|---|
| Primary service | `00001910-0000-1000-8000-00805f9b34fb` | Primary |
| Device to app | `00002bb0-0000-1000-8000-00805f9b34fb` | Notify |
| App to device | `00002bb1-0000-1000-8000-00805f9b34fb` | Write / Write Without Response |
| Standard battery service | `0000180f-0000-1000-8000-00805f9b34fb` | Optional |

An MTU of `247` is recommended. Start the handshake only after service discovery and successful Notify subscription. Connection status `3` means "connecting" and must not be treated as disconnected. Notifications can arrive in rapid succession; match responses using `command + session_id/uid`.

## Binding and Authentication

### Stage One

The fixed initial Android handshake is:

```text
01 01 00 02 01 00
```

The payload is `app_type:u8` (`1=iOS, 2=Android`), `ble_version:u8` (currently `1`), and `app_verify:u8` (`0` for the first stage).

The device responds with `cmd=2`:

```text
ssn                 char[56]
fw_version_flag     char       T=test build, V=release build
fw_version_value    uint8[3]   [71,0,0] represents T0.0.71
bound               uint8      0=unbound, 1=bound
```

Compatibility note: some `T0.0.71` firmware reports raw command ID `1` for this response. If the payload is at least 61 bytes long and matches the identity structure above, parse it as an identity response.

### Authentication Code

The inputs are a two-character ASCII manufacturer code and a two-character ASCII device code. The current manufacturer code for `rec-demo` products is `83`.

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

| Example | Manufacturer code | Device code | Authentication code |
|---|---|---|---|
| `rec-demo-0515` | `83` | `15` | `0n` |
| `rec-demo` with an SN ending in `0511` | `83` | `11` | `0h` |

### Stage Two

Generate and persist a 16-byte alphanumeric token for each device:

```text
data_type           u8       0x01
command             u16      0x0001
app_type            u8       1=iOS, 2=Android
ble_version         u8       0x01
app_verify          u8       0x01
token               char[16]
auth_code           char[2]
reserved            byte[7]  All zeros
name_length         u8       0x04
name                char[4]  "note"
```

Response `result` values: `0` success, `1` token mismatch, `2` recording in progress, `3` rejected by the user, `4` app-side validation required, and `5` manufacturer-code validation failed. The remaining fields are `protocol_version:u16, timezone:i8, mic_mode:u8, mic_gain:u8, adc_gain:u8`.

The token is the binding credential and must be reused after the app restarts. Never print tokens, SSNs, or device secrets in logs.

## BLE Command Table

| cmd | Function | Request payload | Main response |
|---:|---|---|---|
| 1/2 | Handshake/SSN | See above | See above |
| 3 | Status | None | `state:u32, udisk, privacy, key, mic_mode, usb` |
| 4 | Time synchronization | `timestamp:u32, timezone:i8` | Time and tracking-data state |
| 5 | Unbind | `erase_user_data:u8` | Clears token and disconnects; usually no response |
| 6 | Storage capacity | None | `total_kb:u32, free_kb:u32, bytes_per_second:u32, full:u8` |
| 7 | Default password | None | Three password bytes |
| 8 | General settings | See below | Current settings |
| 9 | Battery | None | `charging:u8, level:u8` |
| 10/16/17 | Open/close/query Wi-Fi | None | Status bytes |
| 11 | Button-state change | - | `status:u8` |
| 12 | USB/mass storage | `enable:u8` | `result, config, enabled` |
| 13 | General information | None | Wi-Fi MAC + reserved fields |
| 20/21/22/23 | Recording control | See below | Recording status/file result |
| 26 | File list | `uid, start_session, only_one` | Paginated file entries |
| 28/29/30/31 | Sync/stop/delete | See file section | Status and file data |
| 33/34 | Recording indicator result | See compatibility note | `status:u8` |
| 50/51/52 | FOTA | See online documentation | Segmented update |
| 102/103/104 | Factory reset/privacy/clear | Command-specific | Result status |
| 110 | Heartbeat | - | Firmware-defined data |

`state` values: `0x0001` idle, `0x0002` recording paused, `0x1003` recording, `0x0004` playing, `0x2001` USB, `0x2002` Wi-Fi, `0x2003` FOTA, and `0x2004` factory test.

Time synchronization uses a UTC Unix timestamp in seconds. `timezone` is the hour offset from UTC; for example, China Standard Time uses `8`.

### General Settings, cmd=8

A read request contains only `action=1`. The write payload is:

```text
action:u8=2
rec_secret:u8       0=normal, 1=discreet, 2=extended-duration
rec_scene:u8        0=unknown, 1=normal, 2=phone
rec_mode:u8         0=original, 1=noise reduction; some projects support 2=extended-duration
mic_gain:u8
adc_gain:u8
auto_shutdown:u16   Minutes; 0=disabled; common value 300
```

Read the current settings before writing and modify only the target field. Otherwise, microphone gain and auto-shutdown values may be overwritten.

### Recording Control

Start recording with `cmd=20`: `rec_type:u8` (`1` normal, `2` live streaming), `scene:u8` (`1` normal, `2` phone, `3` interview, `4` speech, `5` memo, `6` music, `7` Hi-Res), and `session_id:u32` (`0` for a new recording).

Start, pause, and resume responses use:

```text
session_id:u32 + scene:u8 + start:u32 + result:u8
```

Start result values: `0` success, `1` storage full, `2` mass-storage mode, `3` hardware error, `4` already recording, `5` Wi-Fi mode, `6` recording stopped, and `10` unknown error.

The `cmd=23` stop response is `session_id:u32, stop_source:u8, file_exists:u8, file_size:u32`.

### Recording Indicator Compatibility

BLE V3.1 defines read request `cmd=24` with response `33`, and write request `cmd=25` with response `34`. The `T0.0.71` reference implementation also sends `33/34` directly as requests. Firmware should preferably accept `24/33` for reads and `25/34` for writes. Apps should always consume `33/34` as the result commands.

## BLE File Management

### File List, cmd=26

Request: `uid:u32 + start_session:u32 + only_one:u8`.

The response header is `uid:u32 + count:u16 + current:u16`, followed by 10 bytes per entry:

```text
session_id:u32 + file_size:u32 + attribute:u16
```

`attribute=1` means a normal recording and `2` means a phone recording. Each frame contains at most seven entries. The device sends additional pages automatically; aggregate frames with the same `uid` until `count` entries have been received. The device may send the current recording notification while recording and may not respond while mass-storage mode is active.

### File Synchronization, cmd=28

Request:

```text
session_id:u32 + start:u32 + end:u32 + no_ogg_header:u8(usually 0)
```

Response: `session_id:u32 + file_status:u8`. Status values are `0` valid, `1` file-system error, `2` not found, `3` interrupted, and `4` another file cannot be transferred while recording. Other values are firmware-specific errors. Stop immediately instead of continuing to wait for data.

After status `0`, the device sends:

```text
data_type:u8=0x02 + session_id:u32 + offset:u32 + packet_size:u16 + data[N]
```

Write by `offset`; do not rely on notification order. When complete, the device sends an empty packet and `cmd=29 + session_id:u32 + crc:u16`. Current firmware generally reports CRC as `0xFFFF`. The app sends an empty `cmd=29` to stop synchronization, and the device confirms with `cmd=30`. To delete a file, the app sends `cmd=30 + session_id`, and the device responds with `cmd=31 + session_id + result`.

## High-Speed Wi-Fi Transfer

Wi-Fi is disabled by default. The app should start its listener first and then enable the AP over BLE with `cmd=10`. After the phone joins the hotspot, the app acts as the WebSocket Server and the device acts as the Client. The reference port is `8081`; Wi-Fi authentication uses the same token generated during BLE binding. Enabling the AP should not disconnect BLE. Some projects continue to send file-range signaling over BLE.

Current compatibility rule: if the device name has no SN suffix, the SSID may be `<deviceName>-<last 4 SN characters>`, for example `rec-demo-0511`. The password is usually the last eight SN characters. Production firmware must follow its project configuration; never hard-code test credentials in the app.

### WebSocket PDU

```text
+0  pdu_size      uint24 LE   Total PDU length
+3  version       uint8       Currently 1
+4  command       uint16 LE
+6  json_length   uint16 LE
+8  json_data     UTF-8 JSON, optional
    binary_data   Remaining bytes, optional
```

Use `pdu_size` to handle both fragmented and coalesced frames.

| cmd | Direction/purpose |
|---:|---|
| 0 | General error: `{"status":code}` |
| 1 | App sends `token/stamp`; device responds with `status` |
| 2 | Device Hello; some versions include an MD5 token derived from the SN |
| 3 | Device heartbeat with `charging/volume/voltage`; app sends an empty response |
| 4 | App closes Wi-Fi with `{"status":1}` |
| 11 | File-list extension: `uid/start/single` + 10-byte entries |
| 12 | File request/status: `session/scene/start/end` or `session/status` |
| 13 | File data: `session/offset/length/last` + binary |
| 14 | Delete file: `session/scene` |
| 15 | Stop file transfer: `session/scene` |

Wi-Fi V2.1 error codes: `0` success, `1` unknown, `2` version error, `3` unknown command, `4` token error, `5` JSON error, `6` unsupported protocol, `7` invalid parameter, `8` file not found, `9` invalid command sequence, and `10` file read error.

Some projects use BLE `cmd=128` to trigger Wi-Fi data:

```text
01 + command:u16(0x0080) + session_id:u32 + start:u32 + end:u32 + 00
```

The device responds with the same command followed by `session_id:u32 + status:u8`; file content still arrives through WebSocket `cmd=13`. Do not use BLE `128` and WebSocket `12` concurrently for the same file.

Example `cmd=13` JSON:

```json
{"session":1789008513,"offset":0,"length":4096,"last":0}
```

Exactly `length` binary bytes follow the JSON. Validate the session, range, and actual binary length. Do not count duplicate ranges twice in progress. On failure, cancellation, or a file switch, send `cmd=15` to clear the device-side task before continuing.

## File Format

The device uses `.avo` for raw files. On current products, these files usually contain packetized Opus data and are not directly playable by standard media players. Recommended pipeline:

```text
.avo -> validate length -> package as Ogg/Opus (.ogg) -> optionally transcode to AAC-LC (.m4a)
```

- `.ogg` is suitable for in-app playback. AVO-to-OGG packaging generally does not require re-encoding.
- `.m4a` has better compatibility across Android, iOS, and common sharing channels, and is the recommended export format.
- Renaming the extension is not sufficient. Ogg pages, Opus headers, and CRC values must be generated.
- Process large files as streams instead of loading the entire file into JS or Dart memory.

## FOTA Overview

The app starts an update with `cmd=50`. The device requests `[start,end)` ranges with `cmd=52`, and the app sends each segment as `data_type=3 + offset:u32 + size:u16 + data`. Exit/completion uses `cmd=51`. A combined package may contain both Wi-Fi and BLE firmware; split it according to the online specification and validate versions, sizes, and CRC values.

## Implementation Recommendations

- Serialize BLE operations; send only one response-requiring control command at a time.
- Verify that services and characteristics exist before writing; do not rely only on the system's connected state.
- Start the handshake after Notify is ready, and wait for the initial `connecting` state to complete.
- Match responses by command ID, `uid`, or `session_id`, and apply timeouts.
- Wi-Fi and BLE can operate concurrently. Do not clear the BLE session when switching to the device AP.
- Stop the device-side file task after a failure before starting the next file.
- Redact tokens, SNs, and secrets. Require confirmation for destructive operations.

## Integration Checklist

- [ ] Advertising data yields the project code, version, SN, binding state, and protocol version
- [ ] Both Recorder Cards and fixed-name Recorder Beans produce the correct device code
- [ ] First handshake succeeds on iOS and Android, and the token is reused after restart
- [ ] Recording controls and unsolicited hardware-button notifications are fully handled
- [ ] Error states are presented correctly
- [ ] File lists containing more than seven entries are fully aggregated
- [ ] BLE downloads support offsets, duplicate packets, and resume
- [ ] Socket routing remains valid while the device AP has no internet access
- [ ] WebSocket handles fragmentation, coalescing, heartbeat, and reconnect
- [ ] Device tasks are cleared after file failure/cancellation
- [ ] AVO is complete before OGG/M4A conversion starts
- [ ] The device can recover after an OTA failure

## Known Compatibility Notes

- A `T0.0.71` identity response may use raw `cmd=1`.
- The `rec-demo` name does not include the SN; parse it from advertising data.
- Recording-indicator request command IDs differ between firmware versions.
- The public Wi-Fi documentation covers only base commands; `11-15` are project extensions.
- `cmd=104` is high risk and may not perform a real clear operation on current firmware.
- File status is formally defined only for `0-4`. Preserve any other raw code and stop the task.

## Verification

Run protocol tests without building Android:

```powershell
npm test
```

## Contact

- Email: `lihonggang@doit.am`
- YouTube: [DOIT product demo](https://youtu.be/hPDQxNm4Gzo)
