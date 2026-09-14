const UUIDS = Object.freeze({
  service: '00001910-0000-1000-8000-00805f9b34fb',
  deviceToApp: '00002bb0-0000-1000-8000-00805f9b34fb',
  appToDevice: '00002bb1-0000-1000-8000-00805f9b34fb',
});

const COMMAND = Object.freeze({
  HANDSHAKE: 1,
  SSN: 2,
  STATUS: 3,
  TIME: 4,
  UNBIND: 5,
  STORAGE: 6,
  RESET_PASSWORD: 7,
  GENERAL_SETTINGS: 8,
  BATTERY: 9,
  WIFI_OPEN: 10,
  KEY_CHANGE: 11,
  USB: 12,
  GENERAL_INFO: 13,
  WIFI_CLOSE: 16,
  WIFI_STATUS: 17,
  RECORD_START: 20,
  RECORD_PAUSE: 21,
  RECORD_RESUME: 22,
  RECORD_END: 23,
  RECORD_START_FROM_DEVICE: 24,
  FILE_LIST: 26,
  FILE_SYNC: 28,
  FILE_SYNC_END: 29,
  FILE_SYNC_ABORT: 30,
  FILE_DELETE_RESULT: 31,
  LIGHT_GET_REQUEST: 33,
  LIGHT_GET_RESULT: 33,
  LIGHT_SET_REQUEST: 34,
  LIGHT_SET_RESULT: 34,
  RECORD_MARK: 35,
  OTA_BEGIN: 50,
  OTA_COMPLETE: 51,
  OTA_REQUEST: 52,
  TRACKING_DATA: 61,
  FACTORY_RESET: 102,
  PRIVACY: 103,
  FILE_CLEAR: 104,
  HEARTBEAT: 110,
});

function concatBytes(...parts) {
  const arrays = parts.map(part =>
    part instanceof Uint8Array ? part : Uint8Array.from(part || []),
  );
  const size = arrays.reduce((sum, value) => sum + value.length, 0);
  const output = new Uint8Array(size);
  let offset = 0;
  arrays.forEach(value => {
    output.set(value, offset);
    offset += value.length;
  });
  return output;
}

function bytesToHex(value) {
  return Array.from(value || [], byte =>
    Number(byte).toString(16).padStart(2, '0'),
  ).join('');
}

function hexToBytes(value) {
  const clean = String(value || '').replace(/[^0-9a-f]/gi, '');
  if (clean.length % 2 !== 0) throw new Error('INVALID_HEX');
  return Uint8Array.from(
    {length: clean.length / 2},
    (_, index) => Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16),
  );
}

function utf8Bytes(value) {
  const output = [];
  for (const character of String(value || '')) {
    const code = character.codePointAt(0);
    if (code <= 0x7f) output.push(code);
    else if (code <= 0x7ff) {
      output.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      output.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      output.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(output);
}

function ascii(value, fixedLength) {
  const source = utf8Bytes(value);
  if (fixedLength == null) return source;
  const output = new Uint8Array(fixedLength);
  output.set(source.slice(0, fixedLength));
  return output;
}

function asciiString(value) {
  return String.fromCharCode(...Array.from(value || []).filter(byte => byte));
}

function uint16LE(value) {
  return Uint8Array.from([value & 0xff, (value >>> 8) & 0xff]);
}

function uint32LE(value) {
  const number = Number(value) >>> 0;
  return Uint8Array.from([
    number & 0xff,
    (number >>> 8) & 0xff,
    (number >>> 16) & 0xff,
    (number >>> 24) & 0xff,
  ]);
}

function readUint16LE(bytes, offset = 0) {
  return ((bytes[offset] || 0) | ((bytes[offset + 1] || 0) << 8)) >>> 0;
}

function readUint32LE(bytes, offset = 0) {
  return (
    ((bytes[offset] || 0) |
      ((bytes[offset + 1] || 0) << 8) |
      ((bytes[offset + 2] || 0) << 16) |
      ((bytes[offset + 3] || 0) << 24)) >>>
    0
  );
}

function commandFrame(command, payload = []) {
  return concatBytes([1], uint16LE(command), payload);
}

function firstHandshake() {
  return commandFrame(COMMAND.HANDSHAKE, [2, 1, 0]);
}

function authenticatedHandshake(token, manufacturerCode) {
  const name = ascii('note');
  return commandFrame(
    COMMAND.HANDSHAKE,
    concatBytes(
      [2, 1, 1],
      ascii(token, 16),
      ascii(manufacturerCode, 2),
      new Uint8Array(7),
      [name.length],
      name,
    ),
  );
}

function timeSync(timestampSeconds = Math.floor(Date.now() / 1000), timezone) {
  const zone =
    timezone == null ? Math.round(-new Date().getTimezoneOffset() / 60) : timezone;
  return commandFrame(COMMAND.TIME, concatBytes(uint32LE(timestampSeconds), [zone & 0xff]));
}

function startRecording(scene = 1) {
  return commandFrame(COMMAND.RECORD_START, concatBytes([1, scene & 0xff], uint32LE(0)));
}

function pauseRecording(sessionId) {
  return commandFrame(COMMAND.RECORD_PAUSE, uint32LE(sessionId));
}

function resumeRecording(sessionId, scene = 1) {
  return commandFrame(
    COMMAND.RECORD_RESUME,
    concatBytes(uint32LE(sessionId), [scene & 0xff]),
  );
}

function endRecording() {
  return commandFrame(COMMAND.RECORD_END);
}

function readGeneralSettings() {
  return commandFrame(COMMAND.GENERAL_SETTINGS, [1]);
}

function writeGeneralSettings(settings) {
  const autoShutdown = Number.isInteger(settings.autoShutdown)
    ? settings.autoShutdown
    : 300;
  return commandFrame(
    COMMAND.GENERAL_SETTINGS,
    concatBytes(
      [
        2,
        settings.recSecret & 0xff,
        settings.recScene & 0xff,
        settings.recMode & 0xff,
        settings.micGain & 0xff,
        settings.adcGain & 0xff,
      ],
      uint16LE(autoShutdown),
    ),
  );
}

function requestFileList(uid, startSession = 0, onlyOne = 0) {
  return commandFrame(
    COMMAND.FILE_LIST,
    concatBytes(uint32LE(uid), uint32LE(startSession), [onlyOne & 0xff]),
  );
}

function requestFileSync(sessionId, start, end, noOggHeader = 0) {
  return commandFrame(
    COMMAND.FILE_SYNC,
    concatBytes(
      uint32LE(sessionId),
      uint32LE(start),
      uint32LE(end),
      [noOggHeader & 0xff],
    ),
  );
}

function deleteFile(sessionId) {
  return commandFrame(COMMAND.FILE_SYNC_ABORT, uint32LE(sessionId));
}

function setPrivacy(enabled) {
  return commandFrame(COMMAND.PRIVACY, [enabled ? 1 : 0]);
}

function setUsb(enabled) {
  return commandFrame(COMMAND.USB, [enabled ? 1 : 0]);
}

function versionBytes(version) {
  const match = /^([TV])(\d+)\.(\d+)\.(\d+)$/i.exec(String(version || '').trim());
  if (!match) throw new Error('VERSION_INVALID');
  return Uint8Array.from([
    match[1].toUpperCase().charCodeAt(0),
    Number(match[4]) & 0xff,
    Number(match[3]) & 0xff,
    Number(match[2]) & 0xff,
  ]);
}

function crc16Update(crc, value) {
  let result = ((((crc & 0xff) << 8) | ((crc >>> 8) & 0xff)) ^ (value & 0xff)) & 0xffff;
  result = (((result & 0xff) >>> 4) ^ result) & 0xffff;
  result = (((result << 12) & 0xffff) ^ result) & 0xffff;
  return ((((result & 0xff) << 5) ^ result) & 0xffff) >>> 0;
}

function otaBegin(uid, currentVersion, targetVersion, fileSize, crc) {
  return commandFrame(
    COMMAND.OTA_BEGIN,
    concatBytes(
      uint32LE(uid),
      versionBytes(currentVersion),
      versionBytes(targetVersion),
      uint32LE(fileSize),
      uint16LE(crc),
    ),
  );
}

function otaData(offset, data) {
  return concatBytes([3], uint32LE(offset), uint16LE(data.length), data);
}

function otaCancel(uid) {
  return commandFrame(COMMAND.OTA_COMPLETE, concatBytes(uint32LE(uid), [1]));
}

function mapToChar(byte) {
  const code = byte % 62;
  if (code < 10) return String.fromCharCode(48 + code);
  if (code < 36) return String.fromCharCode(65 + code - 10);
  return String.fromCharCode(97 + code - 36);
}

function calculateAuthCode(companyCode, deviceCode) {
  if (String(companyCode).length < 2 || String(deviceCode).length < 2) {
    throw new Error('AUTH_INPUT_INVALID');
  }
  const xor1 = companyCode.charCodeAt(0) ^ deviceCode.charCodeAt(1);
  const xor2 = companyCode.charCodeAt(1) ^ deviceCode.charCodeAt(0);
  const authCode = (xor1 * 17 + xor2 * 7) % 0xffff;
  return mapToChar((authCode >>> 8) & 0xff) + mapToChar(authCode & 0xff);
}

function deviceCodeFromName(name, ssn = '') {
  const match =
    /(\d{4})$/i.exec(String(name || '').trim()) ||
    /(\d{4})$/i.exec(String(ssn || '').trim());
  return match ? match[1].slice(-2) : '';
}

function deviceSerialFromAdvertisement(value) {
  const hex = String(value || '').replace(/[^0-9a-f]/gi, '');
  if (hex.length < 32) return '';
  let ascii = '';
  for (let index = 0; index + 1 < hex.length; index += 2) {
    const byte = Number.parseInt(hex.slice(index, index + 2), 16);
    ascii += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '\0';
  }
  return /S[0-9A-Z]{15}/i.exec(ascii)?.[0]?.toUpperCase() || '';
}

function shortUuid(value) {
  const normalized = String(value || '').toLowerCase().replace(/-/g, '');
  return normalized.length >= 8 ? normalized.slice(4, 8) : normalized.slice(-4);
}

function resolveGattProfile(value) {
  let services = value;
  if (typeof services === 'string') {
    try {
      services = JSON.parse(services);
    } catch (_) {
      services = [];
    }
  }
  if (!Array.isArray(services)) services = [];
  const service = services.find(item => shortUuid(item?.uuid) === '1910');
  const characteristics = Array.isArray(service?.chacs)
    ? service.chacs
    : Array.isArray(service?.characteristics)
    ? service.characteristics
    : [];
  const tx = characteristics.find(item => shortUuid(item?.uuid) === '2bb1');
  const rx = characteristics.find(item => shortUuid(item?.uuid) === '2bb0');
  return {
    ready: Boolean(service && tx && rx),
    serviceUuid: service?.uuid || UUIDS.service,
    appToDeviceUuid: tx?.uuid || UUIDS.appToDevice,
    deviceToAppUuid: rx?.uuid || UUIDS.deviceToApp,
    observedServices: services.map(item => String(item?.uuid || '')),
  };
}

function parseIdentity(payload) {
  if (payload.length < 61) throw new Error('IDENTITY_FRAME_SHORT');
  const version = payload.slice(57, 60);
  const flag = String.fromCharCode(payload[56] || 0);
  return {
    ssn: asciiString(payload.slice(0, 56)),
    versionFlag: flag,
    versionBytes: Array.from(version),
    firmwareVersion: `${flag}${version[2] || 0}.${version[1] || 0}.${version[0] || 0}`,
    bound: payload[60] === 1,
  };
}

function parseRecording(payload) {
  if (payload.length < 10) throw new Error('RECORDING_FRAME_SHORT');
  return {
    sessionId: readUint32LE(payload, 0),
    scene: payload[4],
    offset: readUint32LE(payload, 5),
    result: payload[9],
  };
}

function parseCommandFrame(value) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  if (bytes.length < 3) throw new Error('COMMAND_FRAME_SHORT');
  const dataType = bytes[0];
  const rawCommand = readUint16LE(bytes, 1);
  const payload = bytes.slice(3);
  const command = rawCommand === 1 && payload.length >= 61 ? 2 : rawCommand;
  const frame = {dataType, command, rawCommand, payload, raw: bytes};
  if (dataType !== 1) return frame;
  switch (command) {
    case COMMAND.HANDSHAKE:
      frame.value = {
        status: payload[0],
        protocolVersion: readUint16LE(payload, 1),
        timezone: payload[3],
        micMode: payload[4],
        micGain: payload[5],
        adcGain: payload[6],
      };
      break;
    case COMMAND.SSN:
      frame.value = parseIdentity(payload);
      break;
    case COMMAND.STATUS:
      frame.value = {
        state: readUint32LE(payload, 0),
        udisk: payload[4],
        privacy: payload[5],
        keyState: payload[6],
        micMode: payload[7],
        usbEnabled: payload[8],
      };
      break;
    case COMMAND.STORAGE:
      frame.value = {
        totalKb: readUint32LE(payload, 0),
        freeKb: readUint32LE(payload, 4),
        bytesPerSecond: readUint32LE(payload, 8),
        full: payload[12] === 1,
      };
      break;
    case COMMAND.BATTERY:
      frame.value = {charging: payload[0] === 1, level: payload[1] || 0};
      break;
    case COMMAND.RESET_PASSWORD:
      frame.value = {password: asciiString(payload.slice(0, 3))};
      break;
    case COMMAND.GENERAL_SETTINGS:
      frame.value = {
        recSecret: payload[0] || 0,
        recScene: payload[1] || 0,
        recMode: payload[2] || 0,
        micGain: payload[3] || 0,
        adcGain: payload[4] || 0,
        autoShutdown: payload.length >= 7 ? readUint16LE(payload, 5) : null,
      };
      break;
    case COMMAND.WIFI_OPEN:
    case COMMAND.WIFI_CLOSE:
      frame.value = {status: payload[0] || 0};
      break;
    case COMMAND.WIFI_STATUS:
      frame.value = {wifiStatus: payload[0] || 0, apStatus: payload[1] || 0};
      break;
    case COMMAND.KEY_CHANGE:
      frame.value = {status: payload[0] || 0};
      break;
    case COMMAND.USB:
      frame.value = {
        result: payload[0] || 0,
        usbConfig: payload[1] || 0,
        enabled: payload[2] === 1,
      };
      break;
    case COMMAND.GENERAL_INFO:
      frame.value = {rawHex: bytesToHex(payload)};
      break;
    case COMMAND.FILE_LIST: {
      const uid = readUint32LE(payload, 0);
      const count = readUint16LE(payload, 4);
      const current = readUint16LE(payload, 6);
      const files = [];
      for (let offset = 8; offset + 10 <= payload.length && files.length < 7; offset += 10) {
        files.push({
          sessionId: readUint32LE(payload, offset),
          size: readUint32LE(payload, offset + 4),
          attribute: readUint16LE(payload, offset + 8),
        });
      }
      frame.value = {uid, count, current, files};
      break;
    }
    case COMMAND.FILE_SYNC:
      frame.value = {sessionId: readUint32LE(payload, 0), status: payload[4] || 0};
      break;
    case COMMAND.FILE_SYNC_END:
      frame.value = {sessionId: readUint32LE(payload, 0), crc: readUint16LE(payload, 4)};
      break;
    case COMMAND.FILE_SYNC_ABORT:
      frame.value = {
        sessionId: payload.length >= 4 ? readUint32LE(payload, 0) : null,
        result: payload.length >= 5 ? payload[4] : 0,
      };
      break;
    case COMMAND.FILE_DELETE_RESULT:
      frame.value = {sessionId: readUint32LE(payload, 0), result: payload[4] || 0};
      break;
    case COMMAND.LIGHT_GET_RESULT:
    case COMMAND.LIGHT_SET_RESULT:
      frame.value = {lightOn: payload[0] === 1, hidden: payload[0] !== 1};
      break;
    case COMMAND.PRIVACY:
      frame.value = {
        status: payload[0] || 0,
        privacy: payload[1] || 0,
        privacy1: payload[2] || 0,
        enabled: payload[1] === 1,
      };
      break;
    case COMMAND.OTA_BEGIN:
      frame.value = {
        uid: readUint32LE(payload, 0),
        status: payload[4] || 0,
        versionFlag: String.fromCharCode(payload[5] || 0),
        versionBytes: Array.from(payload.slice(6, 9)),
      };
      break;
    case COMMAND.OTA_COMPLETE:
      frame.value = {uid: readUint32LE(payload, 0), status: payload[4] || 0};
      break;
    case COMMAND.OTA_REQUEST:
      frame.value = {
        uid: readUint32LE(payload, 0),
        start: readUint32LE(payload, 4),
        end: readUint32LE(payload, 8),
      };
      break;
    case COMMAND.RECORD_START:
    case COMMAND.RECORD_START_FROM_DEVICE:
    case COMMAND.RECORD_PAUSE:
    case COMMAND.RECORD_RESUME:
      frame.value = parseRecording(payload);
      break;
    case COMMAND.RECORD_END:
      frame.value = {
        sessionId: readUint32LE(payload, 0),
        source: payload[4],
        fileExists: payload[5] === 1,
        fileSize: readUint32LE(payload, 6),
      };
      break;
    default:
      break;
  }
  return frame;
}

function parseAudioFrame(value) {
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value || []);
  if (bytes.length < 11 || bytes[0] !== 2) throw new Error('AUDIO_FRAME_SHORT');
  const size = readUint16LE(bytes, 9);
  if (bytes.length < 11 + size) throw new Error('AUDIO_FRAME_TRUNCATED');
  return {
    dataType: 2,
    sessionId: readUint32LE(bytes, 1),
    start: readUint32LE(bytes, 5),
    size,
    data: bytes.slice(11, 11 + size),
    terminal: readUint32LE(bytes, 5) === 0xffffffff,
  };
}

function parseQuery(query) {
  return String(query || '')
    .split('&')
    .reduce((result, pair) => {
      const separator = pair.indexOf('=');
      if (separator < 0) return result;
      const decode = value => {
        try {
          return decodeURIComponent(value.replace(/\+/g, ' '));
        } catch (_) {
          return value;
        }
      };
      result[decode(pair.slice(0, separator))] = decode(pair.slice(separator + 1));
      return result;
    }, {});
}

module.exports = {
  COMMAND,
  UUIDS,
  authenticatedHandshake,
  bytesToHex,
  calculateAuthCode,
  commandFrame,
  concatBytes,
  crc16Update,
  deviceCodeFromName,
  deviceSerialFromAdvertisement,
  deleteFile,
  endRecording,
  firstHandshake,
  hexToBytes,
  parseCommandFrame,
  parseAudioFrame,
  otaBegin,
  otaCancel,
  otaData,
  parseQuery,
  pauseRecording,
  readUint16LE,
  readUint32LE,
  resolveGattProfile,
  requestFileList,
  requestFileSync,
  readGeneralSettings,
  resumeRecording,
  shortUuid,
  startRecording,
  setPrivacy,
  setUsb,
  timeSync,
  uint16LE,
  uint32LE,
  versionBytes,
  writeGeneralSettings,
};
