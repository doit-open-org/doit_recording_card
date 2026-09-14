import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import RNFS from 'react-native-fs';
import binaryToBase64 from 'react-native/Libraries/Utilities/binaryToBase64';
import NativeLocalStorage from '../../specs/NativeLocalStorage';
import {parseJsonValue, parseNativeBleMessage} from '../utils/nativeBleEvent';
import {
  COMMAND,
  authenticatedHandshake,
  bytesToHex,
  calculateAuthCode,
  commandFrame,
  crc16Update,
  deleteFile,
  deviceCodeFromName,
  deviceSerialFromAdvertisement,
  endRecording,
  firstHandshake,
  hexToBytes,
  parseCommandFrame,
  parseAudioFrame,
  otaBegin,
  otaCancel,
  otaData,
  pauseRecording,
  readGeneralSettings,
  resolveGattProfile,
  requestFileList,
  requestFileSync,
  resumeRecording,
  shortUuid,
  startRecording,
  setPrivacy,
  setUsb,
  timeSync,
  writeGeneralSettings,
} from '../utils/protocol';

const NATIVE_EVENT = 'callJsRnBle';
const NATIVE_WIFI_EVENT = 'callJsRnWifi';
const PREFERRED_MTU = 247;
const CONNECT_TIMEOUT_MS = 12000;
const SERVICE_TIMEOUT_MS = 6500;
const RESPONSE_TIMEOUT_MS = 3500;
const SCAN_TIMEOUT_MS = 7000;
const MANUFACTURER_CODE = '83';
const FATAL_SESSION_ERRORS = new Set([
  'BLE_DISCONNECTED',
  'BLE_CONNECT_FAILED',
  'BLE_CONNECT_TIMEOUT',
  'BLE_SERVICE_MISSING',
  'HANDSHAKE_REJECTED',
  'HANDSHAKE_TIMEOUT',
  'NOT_AUTHENTICATED',
]);
const INITIALIZE_RETRY_ERRORS = new Set([
  'BLE_DISCONNECTED',
  'BLE_CONNECT_FAILED',
  'BLE_CONNECT_TIMEOUT',
  'BLE_SERVICE_MISSING',
  'BLE_SERVICES_TIMEOUT',
  'IDENTITY_TIMEOUT',
  'HANDSHAKE_TIMEOUT',
]);

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function normalizeMac(value) {
  return String(value || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
}

function sameMac(left, right) {
  return normalizeMac(left) === normalizeMac(right);
}

function sessionError(code, details) {
  const error = new Error(code);
  error.code = code;
  error.details = details;
  return error;
}

function randomToken() {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let value = '';
  for (let index = 0; index < 16; index += 1) {
    value += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return value;
}

function createRecorderBleSession({
  mac,
  deviceId = '',
  deviceName = '',
  broadcastData = '',
  connected = false,
}) {
  let resolvedDeviceName = deviceName;
  let resolvedDeviceSerial = deviceSerialFromAdvertisement(broadcastData);
  let isConnected = Boolean(connected);
  let isConnecting = false;
  let isAuthenticated = false;
  let subscription = null;
  let wifiSubscription = null;
  let iosEmitter = null;
  let stopped = false;
  let waiters = [];
  let gattProfile = resolveGattProfile([]);
  let operationQueue = Promise.resolve();
  let fileListTask = null;
  let fileTransfer = null;
  let otaTask = null;
  let bindToken = '';
  let snapshot = {
    stage: 'idle',
    connected: isConnected,
    authenticated: false,
    deviceName: resolvedDeviceName,
    identity: null,
    protocolVersion: null,
    status: null,
    battery: null,
    storage: null,
    settings: null,
    wifi: null,
    wifiTransport: {server: false, connected: false, authenticated: false},
    usb: null,
    privacy: null,
    files: [],
    fileListLoaded: false,
    transfer: null,
    ota: null,
    recording: null,
    lastError: null,
  };
  const listeners = new Set();

  function publish(patch) {
    snapshot = {...snapshot, ...patch};
    listeners.forEach(listener => listener(snapshot));
  }

  function sendNative(type, data) {
    if (stopped) throw sessionError('SESSION_STOPPED');
    if (!NativeLocalStorage?.sendThirdBleData) {
      throw sessionError('BLE_BRIDGE_UNAVAILABLE');
    }
    NativeLocalStorage.sendThirdBleData(JSON.stringify({type, data}));
  }

  function waitFor(predicate, timeoutMs, timeoutCode) {
    return new Promise((resolve, reject) => {
      const waiter = {predicate, resolve, reject, timeoutCode};
      waiter.timer = setTimeout(() => {
        waiters = waiters.filter(item => item !== waiter);
        reject(sessionError(timeoutCode));
      }, timeoutMs);
      waiters.push(waiter);
    });
  }

  function settleWaiters(event) {
    waiters = waiters.filter(waiter => {
      if (!waiter.predicate(event)) return true;
      clearTimeout(waiter.timer);
      waiter.resolve(event);
      return false;
    });
  }

  function rejectWaiters(error, shouldReject = () => true) {
    const retained = [];
    waiters.forEach(waiter => {
      if (!shouldReject(waiter)) {
        retained.push(waiter);
        return;
      }
      clearTimeout(waiter.timer);
      waiter.reject(error);
    });
    waiters = retained;
  }

  function applyFrame(frame) {
    const value = frame.value;
    if (!value) return;
    switch (frame.command) {
      case COMMAND.SSN:
        publish({identity: value});
        break;
      case COMMAND.STATUS:
        publish({status: value});
        break;
      case COMMAND.BATTERY:
        publish({battery: value});
        break;
      case COMMAND.STORAGE:
        publish({storage: value});
        break;
      case COMMAND.GENERAL_SETTINGS:
        publish({settings: value});
        break;
      case COMMAND.WIFI_OPEN:
      case COMMAND.WIFI_CLOSE:
        publish({
          wifi: {
            ...snapshot.wifi,
            operationStatus: value.status,
            ...(value.status === 2 || value.status === 3
              ? {wifiStatus: value.status}
              : {}),
            ...(value.status === 4 || value.status === 5
              ? {apStatus: value.status}
              : {}),
          },
        });
        break;
      case COMMAND.WIFI_STATUS:
        publish({wifi: value});
        break;
      case COMMAND.USB:
        publish({usb: value});
        break;
      case COMMAND.PRIVACY:
        publish({privacy: value});
        break;
      case COMMAND.FILE_LIST:
        if (fileListTask && value.uid === fileListTask.uid) {
          value.files.forEach(file => fileListTask.files.set(file.sessionId, file));
          const files = Array.from(fileListTask.files.values()).sort(
            (left, right) => right.sessionId - left.sessionId,
          );
          publish({files, fileListLoaded: true});
          if (files.length >= value.count || value.current + value.files.length >= value.count) {
            clearTimeout(fileListTask.timer);
            fileListTask.resolve(files);
            fileListTask = null;
          }
        }
        break;
      case COMMAND.RECORD_START:
      case COMMAND.RECORD_START_FROM_DEVICE:
        if (value.result === 0) publish({recording: {...value, mode: 'recording'}});
        break;
      case COMMAND.RECORD_PAUSE:
        if (value.result === 0) publish({recording: {...value, mode: 'paused'}});
        break;
      case COMMAND.RECORD_RESUME:
        if (value.result === 0) publish({recording: {...value, mode: 'recording'}});
        break;
      case COMMAND.RECORD_END:
        publish({recording: {...value, mode: 'idle'}});
        break;
      case COMMAND.LIGHT_GET_RESULT:
      case COMMAND.LIGHT_SET_RESULT:
        publish({settings: {...snapshot.settings, hiddenRecording: value.hidden}});
        break;
      case COMMAND.FILE_SYNC_END:
        completeFileTransfer(value);
        break;
      case COMMAND.OTA_BEGIN:
        if (otaTask && value.uid === otaTask.uid && ![0, 9, 14].includes(value.status)) {
          failOta(sessionError('OTA_REJECTED', value.status));
        }
        break;
      case COMMAND.OTA_REQUEST:
        if (otaTask && value.uid === otaTask.uid) void transferOtaRange(value);
        break;
      case COMMAND.OTA_COMPLETE:
        if (otaTask && value.uid === otaTask.uid) {
          if (value.status === 0) completeOta();
          else if (value.status !== 2) failOta(sessionError('OTA_FAILED', value.status));
        }
        break;
      default:
        break;
    }
  }

  function base64ToBytes(value) {
    const binary = global.atob(String(value || ''));
    return Uint8Array.from({length: binary.length}, (_, index) => binary.charCodeAt(index));
  }

  async function transferOtaRange(range) {
    const task = otaTask;
    if (!task || task.transferring) return;
    const start = Number(range.start);
    const end = range.end > 0 ? Math.min(Number(range.end), task.size) : task.size;
    if (start < 0 || start >= task.size || end <= start) {
      failOta(sessionError('OTA_RANGE_INVALID', range));
      return;
    }
    task.transferring = true;
    try {
      const frames = [];
      let offset = start;
      while (offset < end) {
        const length = Math.min(80, end - offset);
        const encoded = await RNFS.read(task.path, length, offset, 'base64');
        const bytes = base64ToBytes(encoded);
        if (bytes.length !== length) throw sessionError('OTA_FILE_READ_FAILED');
        frames.push(otaData(offset, bytes));
        offset += bytes.length;
      }
      sendNative(1000, {
        mac,
        serviceUuid: gattProfile.serviceUuid,
        chacUuid: gattProfile.appToDeviceUuid,
        pkgs: frames.map(bytesToHex),
        sn: `aicard-ota-${task.uid}-${start}`,
        mtu: PREFERRED_MTU,
        timeout: 10000,
        needFaq: false,
        fastMode: true,
      });
      task.sent = Math.max(task.sent, end);
      publish({
        ota: {
          state: 'transferring',
          sent: task.sent,
          total: task.size,
          progress: Math.min(99, Math.round((task.sent / task.size) * 100)),
          fileName: task.fileName,
        },
      });
      resetOtaTimeout(task);
    } catch (error) {
      failOta(error);
    } finally {
      if (otaTask === task) task.transferring = false;
    }
  }

  function resetOtaTimeout(task) {
    clearTimeout(task.timer);
    task.timer = setTimeout(() => failOta(sessionError('OTA_TIMEOUT')), 15000);
  }

  function failOta(error) {
    const task = otaTask;
    if (!task) return;
    otaTask = null;
    clearTimeout(task.timer);
    publish({ota: null});
    task.reject(error);
  }

  function completeOta() {
    const task = otaTask;
    if (!task) return;
    otaTask = null;
    clearTimeout(task.timer);
    publish({ota: {state: 'complete', sent: task.size, total: task.size, progress: 100, fileName: task.fileName}});
    task.resolve({size: task.size, crc: task.crc});
  }

  function appendAudioPacket(packet) {
    const task = fileTransfer;
    if (!task || packet.sessionId !== task.sessionId || packet.terminal) return;
    if (packet.start > task.received) {
      failFileTransfer(sessionError('FILE_OFFSET_GAP', {expected: task.received, actual: packet.start}));
      return;
    }
    const overlap = Math.max(0, task.received - packet.start);
    if (overlap >= packet.data.length) return;
    const data = packet.data.slice(overlap);
    const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    task.writeQueue = task.writeQueue.then(() =>
      RNFS.appendFile(task.partialPath, binaryToBase64(buffer), 'base64'),
    );
    task.writeQueue.catch(error => {
      if (fileTransfer === task) failFileTransfer(error);
    });
    task.received += data.length;
    publish({
      transfer: {
        sessionId: task.sessionId,
        received: task.received,
        total: task.expected,
        progress: task.expected > 0 ? Math.min(99, Math.round((task.received / task.expected) * 100)) : 0,
      },
    });
    resetFileTransferTimeout(task);
  }

  function resetFileTransferTimeout(task) {
    clearTimeout(task.timer);
    task.timer = setTimeout(
      () => failFileTransfer(sessionError('FILE_TRANSFER_TIMEOUT')),
      8000,
    );
  }

  function failFileTransfer(error) {
    const task = fileTransfer;
    if (!task) return;
    fileTransfer = null;
    clearTimeout(task.timer);
    publish({transfer: null});
    task.reject(error);
  }

  function completeFileTransfer(footer) {
    const task = fileTransfer;
    if (!task || footer.sessionId !== task.sessionId) return;
    fileTransfer = null;
    clearTimeout(task.timer);
    task.writeQueue
      .then(async () => {
        const stat = await RNFS.stat(task.partialPath);
        if (Number(stat.size) !== task.expected) {
          throw sessionError('FILE_SIZE_MISMATCH', {
            expected: task.expected,
            actual: Number(stat.size),
          });
        }
        if (await RNFS.exists(task.path)) await RNFS.unlink(task.path);
        await RNFS.moveFile(task.partialPath, task.path);
        publish({transfer: null});
        task.resolve({path: task.path, size: Number(stat.size), crc: footer.crc});
      })
      .catch(task.reject);
  }

  function handleNativeEvent(raw) {
    const message = parseNativeBleMessage(raw);
    if (!message) return;
    const type = Number(message.type);
    const data = parseJsonValue(message.data) || message.data || {};
    if (data.mac && mac && !sameMac(data.mac, mac)) return;

    if (type === 2007) {
      const connectStatus = Number(data.connectStatus);
      isConnected = connectStatus === 1;
      isConnecting = connectStatus === 3;
      if (connectStatus === 2) {
        isAuthenticated = false;
        publish({stage: 'disconnected', connected: false, authenticated: false});
        rejectWaiters(
          sessionError('BLE_DISCONNECTED'),
          waiter => !String(waiter.timeoutCode || '').startsWith('WIFI_'),
        );
      } else if (isConnected) {
        publish({connected: true});
      } else {
        publish({stage: 'connecting', connected: false});
      }
    } else if (type === 2012) {
      rejectWaiters(sessionError('BLE_CONNECT_FAILED', data.errorCode));
    } else if (type === 2010 || type === 2013) {
      const reportedName = String(data.bleName || data.name || '').trim();
      const reportedSerial = deviceSerialFromAdvertisement(
        data.broadcastData || data.boardcast || '',
      );
      if (reportedName) {
        resolvedDeviceName = reportedName;
        publish({deviceName: reportedName});
      }
      if (reportedSerial) resolvedDeviceSerial = reportedSerial;
      if (type === 2010 && data.connectStatus != null) {
        const connectStatus = Number(data.connectStatus);
        isConnected = connectStatus === 1;
        isConnecting = connectStatus === 3;
        publish({connected: isConnected});
      }
    } else if (
      type === 2200 &&
      shortUuid(data.serviceUuid) === '1910' &&
      shortUuid(data.chacUuid) === '2bb0'
    ) {
      try {
        const bytes = hexToBytes(data.pkg);
        if (bytes[0] === 2) {
          const packet = parseAudioFrame(bytes);
          appendAudioPacket(packet);
          settleWaiters({kind: 'audio', packet});
        } else {
          const frame = parseCommandFrame(bytes);
          applyFrame(frame);
          settleWaiters({kind: 'frame', frame});
        }
      } catch (error) {
        publish({lastError: {code: 'BLE_FRAME_INVALID', details: error?.message}});
      }
    }
    settleWaiters({kind: 'native', type, data});
  }

  function handleNativeWifiEvent(raw) {
    const message = parseNativeBleMessage(raw);
    if (!message) return;
    const type = Number(message.type);
    const data = parseJsonValue(message.data) || message.data || {};
    if (type === 2600) {
      const state = String(data.event || '');
      if (['disconnected', 'stopped', 'error'].includes(state)) {
        rejectWaiters(
          sessionError('WIFI_DISCONNECTED', data.reason || data.message),
          waiter => String(waiter.timeoutCode || '').startsWith('WIFI_'),
        );
      }
      publish({
        ...(['disconnected', 'stopped', 'error'].includes(state)
          ? {stage: isAuthenticated ? 'ready' : 'disconnected'}
          : {}),
        ...(['disconnected', 'stopped', 'error'].includes(state) ? {transfer: null} : {}),
        ...(['disconnected', 'stopped', 'error'].includes(state)
          ? {wifi: {...snapshot.wifi, wifiStatus: 0, apStatus: 0}}
          : state === 'ready'
          ? {wifi: {...snapshot.wifi, wifiStatus: 2, apStatus: 5}}
          : {}),
        wifiTransport: {
          ...snapshot.wifiTransport,
          server: !['stopped'].includes(state),
          connected: ['connected', 'ready'].includes(state),
          authenticated: state === 'ready',
          state,
        },
      });
    } else if (type === 2601) {
      publish({files: Array.isArray(data.files) ? data.files : []});
    } else if (type === 2602) {
      publish({transfer: {...data, transport: 'wifi'}});
    } else if (type === 2603) {
      publish({transfer: null, lastDownload: data});
    } else if (type === 2604 && Number(data.status) === 0) {
      publish({files: snapshot.files.filter(file => Number(file.sessionId) !== Number(data.sessionId))});
    } else if (type === 2605) {
      publish({
        transfer: null,
        ...(data.code !== 'WIFI_FILE_CANCELLED'
          ? {lastError: {code: data.code || 'WIFI_TRANSFER_FAILED', details: data.status || data.message}}
          : {}),
      });
    }
    settleWaiters({kind: 'wifi', type, data});
  }

  function start() {
    if (subscription) return;
    stopped = false;
    if (Platform.OS === 'ios' && NativeModules?.NativeEventSendModule) {
      NativeModules.NativeEventSendModule.myInit?.();
      iosEmitter = new NativeEventEmitter(NativeModules.NativeEventSendModule);
      subscription = iosEmitter.addListener(NATIVE_EVENT, handleNativeEvent);
    } else {
      subscription = DeviceEventEmitter.addListener(NATIVE_EVENT, handleNativeEvent);
    }
    wifiSubscription = DeviceEventEmitter.addListener(NATIVE_WIFI_EVENT, handleNativeWifiEvent);
  }

  function stop() {
    stopped = true;
    subscription?.remove();
    subscription = null;
    wifiSubscription?.remove();
    wifiSubscription = null;
    iosEmitter = null;
    isAuthenticated = false;
    if (fileListTask) {
      clearTimeout(fileListTask.timer);
      fileListTask.reject(sessionError('SESSION_STOPPED'));
      fileListTask = null;
    }
    failFileTransfer(sessionError('SESSION_STOPPED'));
    failOta(sessionError('SESSION_STOPPED'));
    rejectWaiters(sessionError('SESSION_STOPPED'));
    try {
      NativeLocalStorage?.sendThirdBleData?.(JSON.stringify({
        type: 101,
        data: {command: 'recorder_wifi_stop'},
      }));
    } catch (_) {
    }
  }

  async function refreshConnectionState() {
    const reply = waitFor(
      event => event.kind === 'native' && event.type === 2010,
      1500,
      'BLE_STATE_TIMEOUT',
    );
    sendNative(1007, {mac});
    await reply.catch(() => undefined);
  }

  async function scanForTarget() {
    if (Platform.OS !== 'android') return;
    publish({stage: 'scanning'});
    const reply = waitFor(
      event => event.kind === 'native' && event.type === 2013 && sameMac(event.data?.mac, mac),
      SCAN_TIMEOUT_MS + 500,
      'BLE_SCAN_TIMEOUT',
    );
    sendNative(1013, {enable: true, timeout: SCAN_TIMEOUT_MS});
    try {
      await reply;
    } finally {
      sendNative(1013, {enable: false, timeout: 0});
      await wait(200);
    }
  }

  async function ensureConnected() {
    if (!mac) throw sessionError('BLE_MAC_MISSING');
    start();
    await refreshConnectionState();
    if (!isConnected && isConnecting) {
      await waitFor(
        event =>
          event.kind === 'native' &&
          ((event.type === 2007 && Number(event.data?.connectStatus) !== 3) ||
            event.type === 2012),
        CONNECT_TIMEOUT_MS,
        'BLE_CONNECT_TIMEOUT',
      ).catch(() => undefined);
    }
    if (!isConnected) await scanForTarget().catch(() => undefined);
    if (!isConnected) {
      publish({stage: 'connecting'});
      const reply = waitFor(
        event =>
          event.kind === 'native' &&
          ((event.type === 2007 && Number(event.data?.connectStatus) === 1) ||
            event.type === 2008 ||
            event.type === 2012),
        CONNECT_TIMEOUT_MS,
        'BLE_CONNECT_TIMEOUT',
      );
      sendNative(1009, {mac, timeout: 10000});
      const event = await reply;
      if (event.type === 2012) throw sessionError('BLE_CONNECT_FAILED');
      isConnected = true;
      publish({connected: true});
      await wait(300);
    }
  }

  async function requestServices() {
    if (gattProfile.ready) return;
    const deadline = Date.now() + SERVICE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const reply = waitFor(
        event => event.kind === 'native' && (event.type === 2008 || event.type === 2009),
        1200,
        'BLE_SERVICES_TIMEOUT',
      );
      sendNative(1004, {mac});
      const event = await reply.catch(() => null);
      if (event) {
        gattProfile = resolveGattProfile(event.data?.services);
        if (gattProfile.ready) return;
      }
      await wait(200);
    }
    throw sessionError('BLE_SERVICE_MISSING', gattProfile.observedServices);
  }

  async function prepareTransport() {
    await ensureConnected();
    publish({stage: 'discovering'});
    await requestServices();
    const mtuReply = waitFor(
      event => event.kind === 'native' && event.type === 2205,
      1800,
      'BLE_MTU_TIMEOUT',
    );
    sendNative(1006, {mac, size: PREFERRED_MTU});
    await mtuReply.catch(() => undefined);
    publish({stage: 'subscribing'});
    sendNative(1003, {
      mac,
      serviceUuid: gattProfile.serviceUuid,
      notifyUuid: gattProfile.deviceToAppUuid,
      enable: true,
    });
    await wait(Platform.OS === 'ios' ? 700 : 350);
  }

  function write(frame) {
    sendNative(1000, {
      mac,
      serviceUuid: gattProfile.serviceUuid,
      chacUuid: gattProfile.appToDeviceUuid,
      pkgs: [bytesToHex(frame)],
      sn: `aicard-${Date.now()}`,
      mtu: PREFERRED_MTU,
      timeout: 2500,
      needFaq: false,
      fastMode: false,
    });
  }

  async function calculateFileCrc(path, size) {
    let crc = 0xffff;
    for (let offset = 0; offset < size; offset += 64 * 1024) {
      const length = Math.min(64 * 1024, size - offset);
      const bytes = base64ToBytes(await RNFS.read(path, length, offset, 'base64'));
      for (const byte of bytes) crc = crc16Update(crc, byte);
    }
    return crc;
  }

  async function request(frame, commands, timeoutCode, predicate) {
    const accepted = Array.isArray(commands) ? commands : [commands];
    const reply = waitFor(
      event =>
        event.kind === 'frame' &&
        accepted.includes(event.frame.command) &&
        (!predicate || predicate(event.frame)),
      RESPONSE_TIMEOUT_MS,
      timeoutCode,
    );
    write(frame);
    return (await reply).frame;
  }

  function tokenStorageKey() {
    const stableId = deviceCodeFromName(resolvedDeviceName) || deviceId || normalizeMac(mac);
    return `aicard_bind_token_${stableId}`;
  }

  function loadOrCreateToken() {
    const key = tokenStorageKey();
    const saved = NativeLocalStorage?.getItem?.(key);
    if (/^[0-9A-Za-z]{16}$/.test(String(saved || ''))) return saved;
    const token = randomToken();
    NativeLocalStorage?.setItem?.(key, token);
    return token;
  }

  function sendWifiNative(command, data = {}) {
    sendNative(101, {command, ...data});
  }

  async function waitForWifiEvent(types, timeoutMs, timeoutCode, predicate) {
    const accepted = Array.isArray(types) ? types : [types];
    const event = await waitFor(
      item => item.kind === 'wifi' &&
        (accepted.includes(item.type) || item.type === 2605) &&
        (item.type === 2605 || !predicate || predicate(item)),
      timeoutMs,
      timeoutCode,
    );
    if (event.type === 2605) {
      throw sessionError(event.data?.code || 'WIFI_TRANSFER_FAILED', event.data?.status || event.data?.message);
    }
    return event;
  }

  async function ensureWifiServer() {
    if (snapshot.wifiTransport?.server) return;
    const reply = waitForWifiEvent(2600, 5000, 'WIFI_SERVER_START_TIMEOUT',
      event => ['listening', 'ready'].includes(String(event.data?.event || '')));
    sendWifiNative('recorder_wifi_start', {token: bindToken || loadOrCreateToken(), port: 8081});
    await reply;
  }

  async function ensureWifiReady() {
    await ensureWifiServer();
    if (snapshot.wifiTransport?.authenticated) return;
    await waitForWifiEvent(2600, 30000, 'WIFI_DEVICE_CONNECT_TIMEOUT',
      event => ['ready', 'auth_failed'].includes(String(event.data?.event || '')));
    if (!snapshot.wifiTransport?.authenticated) throw sessionError('WIFI_AUTH_REJECTED');
  }

  async function readFilesOverWifi() {
    await ensureWifiReady();
    const reply = waitForWifiEvent(2601, 10000, 'WIFI_FILE_LIST_TIMEOUT');
    sendWifiNative('recorder_wifi_list');
    return (await reply).data.files || [];
  }

  async function downloadFileOverWifi(file) {
    const sessionId = Number(file.sessionId);
    publish({
      transfer: {
        state: 'connecting',
        sessionId,
        received: 0,
        total: Number(file.size),
        progress: 0,
        transport: 'wifi',
      },
    });
    try {
      await ensureWifiReady();
      publish({transfer: {...snapshot.transfer, state: 'downloading'}});
      const reply = waitForWifiEvent(2603, 120000, 'WIFI_FILE_TIMEOUT',
        event => Number(event.data?.sessionId) === sessionId);
      sendWifiNative('recorder_wifi_download', {
        sessionId,
        size: Number(file.size),
        scene: 0,
      });
      return (await reply).data;
    } catch (error) {
      publish({transfer: null});
      throw error;
    }
  }

  async function removeFileOverWifi(sessionId, scene) {
    await ensureWifiReady();
    const reply = waitForWifiEvent(2604, 10000, 'WIFI_FILE_DELETE_TIMEOUT',
      event => Number(event.data?.sessionId) === Number(sessionId));
    sendWifiNative('recorder_wifi_delete', {
      sessionId: Number(sessionId),
      scene: 0,
    });
    const result = (await reply).data;
    if (Number(result.status) !== 0) throw sessionError('FILE_DELETE_REJECTED', Number(result.status));
    return result;
  }

  async function initializeInternal() {
    publish({stage: 'connecting', lastError: null});
    await prepareTransport();
    publish({stage: 'identifying'});
    const identityFrame = await request(
      firstHandshake(),
      COMMAND.SSN,
      'IDENTITY_TIMEOUT',
    );
    const identity = identityFrame.value;
    const deviceCode = deviceCodeFromName(
      resolvedDeviceName,
      resolvedDeviceSerial || identity.ssn,
    );
    if (!deviceCode) throw sessionError('DEVICE_CODE_MISSING', resolvedDeviceName);
    const token = loadOrCreateToken();
    bindToken = token;
    const authCode = calculateAuthCode(MANUFACTURER_CODE, deviceCode);
    publish({stage: 'authenticating', identity});
    const handshake = await request(
      authenticatedHandshake(token, authCode),
      COMMAND.HANDSHAKE,
      'HANDSHAKE_TIMEOUT',
    );
    if (handshake.value?.status !== 0) {
      throw sessionError('HANDSHAKE_REJECTED', handshake.value?.status);
    }
    isAuthenticated = true;
    publish({
      stage: 'synchronizing',
      authenticated: true,
      protocolVersion: handshake.value?.protocolVersion ?? null,
    });
    await request(timeSync(), COMMAND.TIME, 'TIME_SYNC_TIMEOUT').catch(() => undefined);
    await refreshInternal();
    publish({stage: 'ready', connected: true, authenticated: true});
    return snapshot;
  }

  async function refreshInternal() {
    if (!isAuthenticated) throw sessionError('NOT_AUTHENTICATED');
    const state = await request(commandFrame(COMMAND.STATUS), COMMAND.STATUS, 'STATUS_TIMEOUT');
    const battery = await request(commandFrame(COMMAND.BATTERY), COMMAND.BATTERY, 'BATTERY_TIMEOUT');
    const storage = await request(commandFrame(COMMAND.STORAGE), COMMAND.STORAGE, 'STORAGE_TIMEOUT');
    const settings = await request(readGeneralSettings(), COMMAND.GENERAL_SETTINGS, 'SETTINGS_TIMEOUT');
    publish({status: state.value, battery: battery.value, storage: storage.value, settings: settings.value});
    await request(
      commandFrame(COMMAND.LIGHT_GET_REQUEST),
      COMMAND.LIGHT_GET_RESULT,
      'LIGHT_TIMEOUT',
    ).catch(() => undefined);
    await request(
      commandFrame(COMMAND.WIFI_STATUS),
      COMMAND.WIFI_STATUS,
      'WIFI_TIMEOUT',
    ).catch(() => undefined);
    return snapshot;
  }

  async function readFilesOverBle() {
      if (fileListTask) throw sessionError('FILE_LIST_BUSY');
      const uid = Date.now() >>> 0;
      const result = new Promise((resolve, reject) => {
        const task = {uid, files: new Map(), resolve, reject, timer: null};
        task.timer = setTimeout(() => {
          if (fileListTask === task) fileListTask = null;
          reject(sessionError('FILE_LIST_TIMEOUT'));
        }, 8000);
        fileListTask = task;
      });
      write(requestFileList(uid));
      return result;
  }

  function readFiles() {
    return serialize(async () => {
      if (isAuthenticated) return readFilesOverBle();
      if (snapshot.wifiTransport?.authenticated && snapshot.fileListLoaded) {
        return snapshot.files;
      }
      if (snapshot.wifiTransport?.connected || snapshot.wifi?.wifiStatus === 2) {
        throw sessionError('WIFI_FILE_LIST_REQUIRES_BLE');
      }
      ensureReady();
      return readFilesOverBle();
    });
  }

  function updateSettings(patch) {
    return serialize(async () => {
      ensureReady();
      const current = snapshot.settings;
      if (!current) throw sessionError('SETTINGS_UNAVAILABLE');
      const frame = await request(
        writeGeneralSettings({...current, ...patch}),
        COMMAND.GENERAL_SETTINGS,
        'SETTINGS_TIMEOUT',
      );
      publish({settings: frame.value});
      return frame.value;
    });
  }

  function setHiddenRecording(enabled) {
    return serialize(async () => {
      ensureReady();
      const current = await request(
        commandFrame(COMMAND.LIGHT_GET_REQUEST),
        COMMAND.LIGHT_GET_RESULT,
        'LIGHT_TIMEOUT',
      );
      if (current.value.hidden === Boolean(enabled)) return current.value;
      const frame = await request(
        commandFrame(COMMAND.LIGHT_SET_REQUEST),
        COMMAND.LIGHT_SET_RESULT,
        'LIGHT_TIMEOUT',
      );
      publish({settings: {...snapshot.settings, hiddenRecording: frame.value.hidden}});
      return frame.value;
    });
  }

  function setWifi(enabled) {
    return serialize(async () => {
      if (!enabled && snapshot.wifiTransport?.connected) {
        sendWifiNative('recorder_wifi_close');
        publish({wifi: {...snapshot.wifi, wifiStatus: 3}});
        return {status: 0};
      }
      ensureReady();
      if (enabled) {
        await readFilesOverBle();
        await ensureWifiServer();
      }
      const command = enabled ? COMMAND.WIFI_OPEN : COMMAND.WIFI_CLOSE;
      const frame = await request(commandFrame(command), command, 'WIFI_TIMEOUT');
      if (frame.value.status !== 0) {
        const code = enabled && frame.value.status === 1
          ? 'WIFI_RECORDING'
          : enabled && frame.value.status === 6
          ? 'WIFI_LOW_BATTERY'
          : 'WIFI_REJECTED';
        throw sessionError(code, frame.value.status);
      }
      if (enabled) {
        let lastStatus = null;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          await wait(600);
          lastStatus = (await request(
            commandFrame(COMMAND.WIFI_STATUS),
            COMMAND.WIFI_STATUS,
            'WIFI_TIMEOUT',
          )).value;
          if (lastStatus.wifiStatus === 2 && [4, 5].includes(lastStatus.apStatus)) {
            publish({wifi: lastStatus});
            return frame.value;
          }
          if (attempt === 1 && lastStatus.wifiStatus === 3) {
            await request(commandFrame(COMMAND.WIFI_OPEN), COMMAND.WIFI_OPEN, 'WIFI_TIMEOUT');
          }
        }
        publish({wifi: lastStatus || {...snapshot.wifi, wifiStatus: 0, apStatus: 0}});
        throw sessionError('WIFI_AP_START_TIMEOUT', lastStatus);
      }
      publish({wifi: {...snapshot.wifi, wifiStatus: 3, apStatus: 0}});
      sendWifiNative('recorder_wifi_stop');
      return frame.value;
    });
  }

  function readWifiStatus() {
    return serialize(async () => {
      ensureReady();
      return (await request(commandFrame(COMMAND.WIFI_STATUS), COMMAND.WIFI_STATUS, 'WIFI_TIMEOUT')).value;
    });
  }

  function checkWifiConnection() {
    if (snapshot.wifiTransport?.authenticated) {
      return Promise.resolve(snapshot.wifiTransport);
    }
    return Promise.reject(sessionError('WIFI_DISCONNECTED'));
  }

  function updateUsb(enabled) {
    return serialize(async () => {
      ensureReady();
      const frame = await request(setUsb(enabled), COMMAND.USB, 'USB_TIMEOUT');
      if (frame.value.result !== 0) throw sessionError('USB_REJECTED', frame.value.result);
      return frame.value;
    });
  }

  function updatePrivacy(enabled) {
    return serialize(async () => {
      ensureReady();
      const frame = await request(setPrivacy(enabled), COMMAND.PRIVACY, 'PRIVACY_TIMEOUT');
      if (frame.value.status !== 0) throw sessionError('PRIVACY_REJECTED', frame.value.status);
      return frame.value;
    });
  }

  function resetPassword() {
    return serialize(async () => {
      ensureReady();
      return (await request(commandFrame(COMMAND.RESET_PASSWORD), COMMAND.RESET_PASSWORD, 'PASSWORD_TIMEOUT')).value;
    });
  }

  function removeFile(sessionId) {
    return serialize(async () => {
      const wifiFile = snapshot.files.find(file => Number(file.sessionId) === Number(sessionId));
      if (snapshot.wifiTransport?.authenticated) {
        return removeFileOverWifi(sessionId, Number(wifiFile?.attribute) === 2 ? 2 : 1);
      }
      ensureReady();
      const frame = await request(deleteFile(sessionId), COMMAND.FILE_DELETE_RESULT, 'FILE_DELETE_TIMEOUT');
      if (frame.value.result !== 0) throw sessionError('FILE_DELETE_REJECTED', frame.value.result);
      publish({files: snapshot.files.filter(file => file.sessionId !== sessionId)});
      return frame.value;
    });
  }

  function downloadFile(file) {
    return serialize(async () => {
      if (snapshot.wifiTransport?.authenticated || snapshot.wifi?.wifiStatus === 2) {
        return downloadFileOverWifi(file);
      }
      ensureReady();
      if (fileTransfer) throw sessionError('FILE_TRANSFER_BUSY');
      const directory = `${RNFS.DocumentDirectoryPath}/AIRecorderCard`;
      await RNFS.mkdir(directory);
      const path = `${directory}/${file.sessionId}.avo`;
      const partialPath = `${path}.part`;
      if (await RNFS.exists(partialPath)) await RNFS.unlink(partialPath);
      await RNFS.writeFile(partialPath, '', 'base64');
      const transferPromise = new Promise((resolve, reject) => {
        fileTransfer = {
          sessionId: file.sessionId,
          expected: Number(file.size),
          received: 0,
          path,
          partialPath,
          writeQueue: Promise.resolve(),
          timer: null,
          resolve,
          reject,
        };
        resetFileTransferTimeout(fileTransfer);
      });
      const status = await request(
        requestFileSync(file.sessionId, 0, Number(file.size), 0),
        COMMAND.FILE_SYNC,
        'FILE_SYNC_TIMEOUT',
        frame => frame.value?.sessionId === file.sessionId,
      );
      if (status.value.status !== 0) {
        failFileTransfer(sessionError('FILE_SYNC_REJECTED', status.value.status));
      }
      return transferPromise;
    });
  }

  function abortFileTransfer() {
    if (snapshot.transfer?.transport === 'wifi') {
      sendWifiNative('recorder_wifi_cancel');
      return Promise.resolve();
    }
    if (!fileTransfer) return Promise.resolve();
    write(commandFrame(COMMAND.FILE_SYNC_END));
    failFileTransfer(sessionError('FILE_TRANSFER_CANCELLED'));
    return Promise.resolve();
  }

  function unbind(eraseFiles = false) {
    return serialize(async () => {
      ensureReady();
      write(commandFrame(COMMAND.UNBIND, [eraseFiles ? 1 : 0]));
      NativeLocalStorage?.removeItem?.(tokenStorageKey());
      await wait(500);
      return true;
    });
  }

  function factoryReset() {
    return serialize(async () => {
      ensureReady();
      write(commandFrame(COMMAND.FACTORY_RESET));
      NativeLocalStorage?.removeItem?.(tokenStorageKey());
      await wait(500);
      return true;
    });
  }

  function startOta({path, fileName, targetVersion}) {
    return serialize(async () => {
      ensureReady();
      if (otaTask) throw sessionError('OTA_BUSY');
      if (snapshot.recording?.mode && snapshot.recording.mode !== 'idle') {
        throw sessionError('OTA_RECORDING');
      }
      const normalizedPath = String(path || '').replace(/^file:\/\//, '');
      const stat = await RNFS.stat(normalizedPath);
      const size = Number(stat.size);
      if (!size || size > 1028 * 1024) throw sessionError('OTA_FILE_SIZE_INVALID', size);
      publish({ota: {state: 'checking', sent: 0, total: size, progress: 0, fileName}});
      const crc = await calculateFileCrc(normalizedPath, size);
      const uid = crc >>> 0;
      const currentVersion = snapshot.identity?.firmwareVersion;
      if (!currentVersion) throw sessionError('OTA_CURRENT_VERSION_MISSING');
      const result = new Promise((resolve, reject) => {
        otaTask = {
          uid,
          crc,
          size,
          path: normalizedPath,
          fileName,
          sent: 0,
          transferring: false,
          timer: null,
          resolve,
          reject,
        };
        resetOtaTimeout(otaTask);
      });
      publish({ota: {state: 'waiting', sent: 0, total: size, progress: 0, fileName}});
      write(otaBegin(uid, currentVersion, targetVersion, size, crc));
      return result;
    });
  }

  function cancelOta() {
    if (!otaTask) return Promise.resolve();
    write(otaCancel(otaTask.uid));
    failOta(sessionError('OTA_CANCELLED'));
    return Promise.resolve();
  }

  function serialize(action) {
    const operation = operationQueue.catch(() => undefined).then(action);
    operationQueue = operation;
    return operation.catch(error => {
      const code = error?.code || error?.message || 'UNKNOWN';
      publish({
        ...(FATAL_SESSION_ERRORS.has(code) ? {stage: 'error'} : {}),
        lastError: {code, details: error?.details},
      });
      throw error;
    });
  }

  function ensureReady() {
    if (!isConnected) throw sessionError('BLE_DISCONNECTED');
    if (!isAuthenticated) throw sessionError('NOT_AUTHENTICATED');
  }

  function initialize() {
    return serialize(async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await initializeInternal();
        } catch (error) {
          const code = String(error?.code || error?.message || '');
          if (attempt >= 2 || !INITIALIZE_RETRY_ERRORS.has(code)) throw error;
          publish({stage: 'connecting', lastError: null});
          await wait(attempt === 0 ? 1200 : 1800);
        }
      }
      throw sessionError('BLE_CONNECT_FAILED');
    });
  }

  function refresh() {
    return serialize(async () => {
      ensureReady();
      publish({stage: 'refreshing', lastError: null});
      const result = await refreshInternal();
      publish({stage: 'ready'});
      return result;
    });
  }

  function beginRecording(scene = 1) {
    return serialize(async () => {
      ensureReady();
      const supportedScene = Number(scene) === 2 ? 2 : 1;
      const frame = await request(
        startRecording(supportedScene),
        [COMMAND.RECORD_START, COMMAND.RECORD_START_FROM_DEVICE],
        'RECORD_START_TIMEOUT',
      );
      if (frame.value?.result !== 0) throw sessionError('RECORD_START_REJECTED', frame.value?.result);
      return frame.value;
    });
  }

  function pause() {
    return serialize(async () => {
      ensureReady();
      const sessionId = snapshot.recording?.sessionId;
      if (!sessionId) throw sessionError('RECORD_SESSION_MISSING');
      const frame = await request(pauseRecording(sessionId), COMMAND.RECORD_PAUSE, 'RECORD_PAUSE_TIMEOUT');
      if (frame.value?.result !== 0) throw sessionError('RECORD_PAUSE_REJECTED', frame.value?.result);
      return frame.value;
    });
  }

  function resume(scene = 1) {
    return serialize(async () => {
      ensureReady();
      const sessionId = snapshot.recording?.sessionId;
      if (!sessionId) throw sessionError('RECORD_SESSION_MISSING');
      const supportedScene = Number(scene) === 2 ? 2 : 1;
      const frame = await request(resumeRecording(sessionId, supportedScene), COMMAND.RECORD_RESUME, 'RECORD_RESUME_TIMEOUT');
      if (frame.value?.result !== 0) throw sessionError('RECORD_RESUME_REJECTED', frame.value?.result);
      return frame.value;
    });
  }

  function finishRecording() {
    return serialize(async () => {
      ensureReady();
      const frame = await request(endRecording(), COMMAND.RECORD_END, 'RECORD_END_TIMEOUT');
      return frame.value;
    });
  }

  return {
    beginRecording,
    abortFileTransfer,
    downloadFile,
    factoryReset,
    cancelOta,
    finishRecording,
    initialize,
    onStateChange(listener) {
      listeners.add(listener);
      listener(snapshot);
      return () => listeners.delete(listener);
    },
    pause,
    checkWifiConnection,
    readFiles,
    readWifiStatus,
    removeFile,
    resetPassword,
    refresh,
    resume,
    setHiddenRecording,
    setWifi,
    snapshot: () => snapshot,
    start,
    startOta,
    stop,
    unbind,
    updatePrivacy,
    updateSettings,
    updateUsb,
  };
}

export {createRecorderBleSession};
