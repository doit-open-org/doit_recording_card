const test = require('node:test');
const assert = require('node:assert/strict');
const {
  COMMAND,
  authenticatedHandshake,
  bytesToHex,
  calculateAuthCode,
  commandFrame,
  deleteFile,
  deviceCodeFromName,
  deviceSerialFromAdvertisement,
  firstHandshake,
  hexToBytes,
  parseCommandFrame,
  parseAudioFrame,
  otaBegin,
  otaData,
  crc16Update,
  readGeneralSettings,
  requestFileList,
  requestFileSync,
  resolveGattProfile,
  startRecording,
  timeSync,
  writeGeneralSettings,
} = require('../src/utils/protocol');

test('builds the first Android handshake', () => {
  assert.equal(bytesToHex(firstHandshake()), '010100020100');
});

test('calculates REC-DEMO manufacturer authentication values', () => {
  assert.equal(deviceCodeFromName('rec-demo-0515'), '15');
  assert.equal(deviceCodeFromName('rec-demo', 'S01511ECMK000511'), '11');
  const beanAdvertisement =
    '02010609097265632d64656d6f1153303135313145434d4b30303035313100';
  const beanSerial = deviceSerialFromAdvertisement(beanAdvertisement);
  assert.equal(beanSerial, 'S01511ECMK000511');
  assert.equal(deviceCodeFromName('rec-demo', beanSerial), '11');
  assert.equal(calculateAuthCode('83', '15'), '0n');
  assert.equal(calculateAuthCode('83', '11'), '0h');
});

test('builds the extended authenticated handshake used by the reference APK', () => {
  const frame = authenticatedHandshake('1234567890ABCDEF', '0n');
  assert.equal(frame.length, 36);
  assert.equal(bytesToHex(frame.slice(0, 6)), '010100020101');
  assert.equal(bytesToHex(frame.slice(-5)), '046e6f7465');
});

test('encodes little-endian time and recording commands', () => {
  assert.equal(bytesToHex(timeSync(0x12345678, 8)), '0104007856341208');
  assert.equal(bytesToHex(startRecording(1)), '011400010100000000');
});

test('parses identity and firmware T0.0.71', () => {
  const payload = new Uint8Array(61);
  const ssn = Buffer.from('product+secret', 'ascii');
  payload.set(ssn);
  payload[56] = 'T'.charCodeAt(0);
  payload.set([71, 0, 0], 57);
  payload[60] = 1;
  const frame = parseCommandFrame(Uint8Array.from([1, 2, 0, ...payload]));
  assert.equal(frame.value.ssn, 'product+secret');
  assert.equal(frame.value.firmwareVersion, 'T0.0.71');
  assert.equal(frame.value.bound, true);
});

test('accepts firmware identity sent with raw command 1', () => {
  const payload = new Uint8Array(61);
  payload[56] = 'T'.charCodeAt(0);
  const frame = parseCommandFrame(Uint8Array.from([1, 1, 0, ...payload]));
  assert.equal(frame.command, 2);
  assert.equal(frame.rawCommand, 1);
});

test('resolves the recorder GATT profile', () => {
  const profile = resolveGattProfile([
    {uuid: '1910', chacs: [{uuid: '2BB0'}, {uuid: '2BB1'}]},
  ]);
  assert.equal(profile.ready, true);
  assert.equal(profile.deviceToAppUuid, '2BB0');
  assert.equal(profile.appToDeviceUuid, '2BB1');
});

test('encodes settings and file management requests', () => {
  assert.equal(bytesToHex(readGeneralSettings()), '01080001');
  assert.equal(
    bytesToHex(writeGeneralSettings({recSecret: 1, recScene: 3, recMode: 1, micGain: 2, adcGain: 0x2f, autoShutdown: 300})),
    '01080002010301022f2c01',
  );
  assert.equal(bytesToHex(requestFileList(0x12345678)), '011a00785634120000000000');
  assert.equal(bytesToHex(requestFileSync(0x11223344, 0, 100, 0)), '011c0044332211000000006400000000');
  assert.equal(bytesToHex(deleteFile(0x11223344)), '011e0044332211');
});

test('preserves auto shutdown when toggling T0.0.71 recording settings', () => {
  const current = {
    recSecret: 0,
    recScene: 1,
    recMode: 0,
    micGain: 2,
    adcGain: 0x2f,
    autoShutdown: 300,
  };
  assert.equal(
    bytesToHex(writeGeneralSettings({...current, recSecret: 1})),
    '01080002010100022f2c01',
  );
  assert.equal(
    bytesToHex(writeGeneralSettings({...current, recMode: 1})),
    '01080002000101022f2c01',
  );
});

test('parses file list and audio packet payloads', () => {
  const list = parseCommandFrame(
    Uint8Array.from([
      1, 26, 0,
      1, 0, 0, 0,
      1, 0,
      0, 0,
      0x44, 0x33, 0x22, 0x11,
      100, 0, 0, 0,
      1, 0,
    ]),
  );
  assert.deepEqual(list.value.files[0], {sessionId: 0x11223344, size: 100, attribute: 1});

  const audio = parseAudioFrame(
    Uint8Array.from([2, 0x44, 0x33, 0x22, 0x11, 0, 0, 0, 0, 3, 0, 7, 8, 9]),
  );
  assert.equal(audio.sessionId, 0x11223344);
  assert.deepEqual(Array.from(audio.data), [7, 8, 9]);
});

test('parses privacy and recording light responses', () => {
  assert.deepEqual(parseCommandFrame(hexToBytes('016700000100')).value, {
    status: 0,
    privacy: 1,
    privacy1: 0,
    enabled: true,
  });
  assert.deepEqual(parseCommandFrame(hexToBytes('01210001')).value, {lightOn: true, hidden: false});
  assert.deepEqual(parseCommandFrame(hexToBytes('01220000')).value, {lightOn: false, hidden: true});
  assert.equal(bytesToHex(commandFrame(COMMAND.LIGHT_GET_REQUEST)), '012100');
  assert.equal(bytesToHex(commandFrame(COMMAND.LIGHT_SET_REQUEST)), '012200');
  assert.equal(parseCommandFrame(hexToBytes('01180001000000010000000000')).value.scene, 1);
});

test('encodes the T240 OTA request and two-byte packet length', () => {
  let crc = 0xffff;
  [1, 2, 3].forEach(byte => { crc = crc16Update(crc, byte); });
  const begin = otaBegin(crc, 'T0.0.71', 'T0.0.72', 3, crc);
  assert.equal(begin[0], 1);
  assert.equal(begin[1], 50);
  assert.deepEqual(Array.from(begin.slice(7, 11)), [84, 71, 0, 0]);
  assert.deepEqual(Array.from(begin.slice(11, 15)), [84, 72, 0, 0]);
  assert.equal(bytesToHex(otaData(0x12345678, Uint8Array.from([1, 2, 3]))), '03785634120300010203');
});
