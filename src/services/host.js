import NativeLocalStorage from '../../specs/NativeLocalStorage';

function sendHostType(type, deviceId = '') {
  if (!NativeLocalStorage?.sendDataByType) return;
  NativeLocalStorage.sendDataByType(
    JSON.stringify({
      cmd: 3,
      type: String(type),
      device_id: deviceId,
      msg: {},
    }),
  );
}

function closePanel(deviceId) {
  sendHostType(2000, deviceId);
}

function notifyPanelReady(deviceId) {
  sendHostType(2002, deviceId);
}

export {closePanel, notifyPanelReady};
