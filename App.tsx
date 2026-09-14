import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {keepLocalCopy, pick} from '@react-native-documents/picker';
import Feather from 'react-native-vector-icons/Feather';
import {createRecorderBleSession} from './src/services/recorderBleSession';
import {closePanel, notifyPanelReady} from './src/services/host';
import {parseQuery} from './src/utils/protocol';

type NativeProps = {query?: string};
type Notice = {kind: 'error' | 'success'; text: string} | null;
type Tab = 'record' | 'files' | 'device';

const COLORS = {
  canvas: '#F3F4F6',
  surface: '#FFFFFF',
  hero: '#202225',
  heroSoft: '#2C2F33',
  ink: '#181A1D',
  muted: '#747980',
  line: '#E5E7EA',
  red: '#EA3D45',
  redSoft: '#FCEBED',
  green: '#18856E',
  greenSoft: '#E6F4F0',
  amber: '#A46718',
  amberSoft: '#FFF3DE',
  blue: '#2C6E9B',
};

const STATE_LABELS: Record<number, string> = {
  0x0000: '未知',
  0x0001: '空闲',
  0x0002: '已暂停',
  0x1003: '录音中',
  0x0004: '播放中',
  0x2001: '已连接电脑',
  0x2002: 'Wi-Fi 已开启',
  0x2003: '正在更新',
  0x2004: '设备检测中',
};

const ERROR_LABELS: Record<string, string> = {
  BLE_MAC_MISSING: '没有找到设备信息，请返回后重新连接',
  BLE_CONNECT_TIMEOUT: '连接设备超时，请靠近设备后重试',
  BLE_CONNECT_FAILED: '蓝牙连接失败',
  BLE_DISCONNECTED: '设备连接已断开',
  BLE_SERVICE_MISSING: '无法与录音卡通信，请重新连接设备',
  IDENTITY_TIMEOUT: '读取设备信息超时',
  DEVICE_CODE_MISSING: '无法识别这台设备，请重新连接',
  HANDSHAKE_TIMEOUT: '验证设备超时，请重试',
  HANDSHAKE_REJECTED: '设备验证失败，请先从原账号中移除设备',
  NOT_AUTHENTICATED: '设备还未连接完成，请稍后重试',
  STATUS_TIMEOUT: '读取设备状态超时',
  BATTERY_TIMEOUT: '读取电量超时',
  STORAGE_TIMEOUT: '读取存储空间超时',
  RECORD_START_TIMEOUT: '开始录音超时',
  RECORD_START_REJECTED: '设备无法开始录音',
  RECORD_PAUSE_TIMEOUT: '暂停录音超时',
  RECORD_RESUME_TIMEOUT: '继续录音超时',
  RECORD_END_TIMEOUT: '结束录音超时',
  SETTINGS_TIMEOUT: '保存录音设置超时',
  SETTINGS_UNAVAILABLE: '设备设置尚未读取完成',
  LIGHT_TIMEOUT: '录音灯设置超时',
  WIFI_TIMEOUT: '切换设备 Wi-Fi 超时',
  WIFI_RECORDING: '录音时不能开启设备 Wi-Fi',
  WIFI_LOW_BATTERY: '设备电量较低，请充电后再开启 Wi-Fi',
  WIFI_REJECTED: '设备无法切换 Wi-Fi 状态',
  WIFI_AP_START_TIMEOUT: '设备 Wi-Fi 模块已启动，但热点没有准备完成。请关闭后重新开启',
  WIFI_SERVER_START_TIMEOUT: '快速传输服务启动超时，请重试',
  WIFI_SERVER_START_FAILED: '快速传输服务启动失败',
  WIFI_DEVICE_CONNECT_TIMEOUT: '等待录音卡连接超时，请确认手机已连接设备 Wi-Fi',
  WIFI_AUTH_REJECTED: '录音卡快速传输验证失败',
  WIFI_NOT_READY: '录音卡 Wi-Fi 尚未连接完成',
  WIFI_DISCONNECTED: '设备热点已断开，下载已停止。可重新开启热点，或继续通过蓝牙操作设备',
  WIFI_FILE_LIST_TIMEOUT: '通过 Wi-Fi 读取录音列表超时',
  WIFI_FILE_LIST_STALLED: '录音列表读取中断，请重试',
  WIFI_FILE_LIST_REQUIRES_BLE: '请先关闭设备 Wi-Fi，重新连接蓝牙后刷新录音列表',
  WIFI_FILE_DELETE_TIMEOUT: '通过 Wi-Fi 删除录音超时',
  WIFI_FILE_TIMEOUT: '下载录音超时，请重试',
  WIFI_BLE_REQUEST_FAILED: '设备仍保持 Wi-Fi 连接，但蓝牙文件请求发送失败，请刷新设备后重试',
  WIFI_FILE_REJECTED: '设备暂时无法发送这条录音',
  WIFI_FILE_OPEN_FAILED: '无法在手机中创建录音文件',
  WIFI_FILE_WRITE_FAILED: '录音保存失败，请检查手机存储空间',
  WIFI_FILE_FINALIZE_FAILED: '录音下载完成，但保存文件失败',
  WIFI_FILE_RANGE_INVALID: '收到的录音数据不完整，请重新下载',
  WIFI_SOCKET_ERROR: '设备 Wi-Fi 连接异常',
  USB_TIMEOUT: '切换电脑连接模式超时',
  USB_REJECTED: '无法切换电脑连接模式',
  PRIVACY_TIMEOUT: '隐私保护设置超时',
  PRIVACY_REJECTED: '设备未能更改隐私保护设置',
  PASSWORD_TIMEOUT: '读取默认密码超时',
  FILE_LIST_TIMEOUT: '读取录音文件列表超时',
  FILE_DELETE_TIMEOUT: '删除录音文件超时',
  FILE_DELETE_REJECTED: '设备拒绝删除该录音',
  FILE_SYNC_TIMEOUT: '开始下载录音超时',
  FILE_SYNC_REJECTED: '这条录音暂时无法下载',
  FILE_TRANSFER_TIMEOUT: '下载中断，请重试',
  FILE_TRANSFER_CANCELLED: '已取消下载',
  OTA_REJECTED: '设备无法开始软件更新',
  OTA_FAILED: '设备软件更新失败',
  OTA_TIMEOUT: '软件更新等待超时',
  OTA_FILE_SIZE_INVALID: '选择的升级文件不正确',
  OTA_FILE_READ_FAILED: '无法读取升级文件',
  OTA_RECORDING: '录音过程中不能更新设备软件',
  OTA_CANCELLED: '已取消设备软件更新',
};

const RECORD_START_ERROR_LABELS: Record<number, string> = {
  1: '存储空间已满，无法开始录音',
  2: '设备正在连接电脑，请断开后再录音',
  3: '设备录音硬件异常',
  4: '设备已经在录音中',
  5: '设备 Wi-Fi 已开启，请关闭后再录音',
  6: '设备已停止本次录音请求',
  8: '设备正在更新软件，无法开始录音',
  10: '设备返回未知录音错误',
};

const ERROR_DETAIL_LABELS: Record<string, Record<number, string>> = {
  RECORD_PAUSE_REJECTED: {
    1: '录音已经暂停',
    2: '当前录音发生变化，请刷新设备状态后重试',
    3: '设备暂时无法暂停录音',
  },
  RECORD_RESUME_REJECTED: {
    1: '录音已经继续',
    2: '当前录音发生变化，请刷新设备状态后重试',
    3: '设备暂时无法继续录音',
  },
  FILE_DELETE_REJECTED: {
    1: '录音过程中不能删除文件',
    2: '这条录音已被收藏，暂时不能删除',
    3: '正在播放的录音不能删除',
    4: '设备连接电脑时不能删除录音',
  },
  FILE_SYNC_REJECTED: {1: '下载已取消'},
  WIFI_FILE_REJECTED: {
    1: '设备文件系统异常，请稍后重试',
    2: '这条录音已不存在，请刷新录音列表',
    3: '文件传输已中断，请重新下载',
    4: '设备正在录音，暂时不能下载其他录音',
    5: '这条录音的文件状态异常，当前无法通过 Wi-Fi 下载',
  },
};

const WAVE_BARS = [18, 30, 12, 40, 25, 52, 34, 62, 28, 46, 20, 56, 34, 44, 18, 32, 15];

function formatStorage(kb?: number) {
  const value = Number(kb || 0);
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} GB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} MB`;
  return `${value} KB`;
}

function formatDuration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remain = seconds % 60;
  return [hours, minutes, remain].map(value => String(value).padStart(2, '0')).join(':');
}

function recordingTitle(sessionId: number) {
  const value = Number(sessionId);
  const date = new Date(value * 1000);
  if (value > 1577836800 && value < 4102444800 && !Number.isNaN(date.getTime())) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hour = String(date.getHours()).padStart(2, '0');
    const minute = String(date.getMinutes()).padStart(2, '0');
    return `${month}月${day}日 ${hour}:${minute}`;
  }
  return `录音 ${sessionId}`;
}

function recordingType(attribute: number) {
  return Number(attribute) === 2 ? '电话录音' : '普通录音';
}

function stageLabel(stage: string) {
  const labels: Record<string, string> = {
    idle: '待连接',
    scanning: '查找设备',
    connecting: '连接中',
    discovering: '连接中',
    subscribing: '连接中',
    identifying: '读取设备',
    authenticating: '认证中',
    synchronizing: '同步中',
    refreshing: '刷新中',
    ready: '已连接',
    'wifi-ready': '蓝牙与 Wi-Fi 已连接',
    disconnected: '已断开',
    error: '通信异常',
  };
  return labels[stage] || stage;
}

function statusTone(stage: string) {
  if (stage === 'ready' || stage === 'wifi-ready') return {color: COLORS.green, background: COLORS.greenSoft};
  if (stage === 'error' || stage === 'disconnected') {
    return {color: COLORS.red, background: COLORS.redSoft};
  }
  return {color: COLORS.amber, background: COLORS.amberSoft};
}

function HeaderButton({icon, label, disabled, loading, onPress}: any) {
  return (
    <TouchableOpacity
      accessibilityLabel={label}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.headerButton, disabled && styles.disabled]}>
      {loading ? (
        <ActivityIndicator size="small" color={COLORS.ink} />
      ) : (
        <Feather name={icon} size={21} color={COLORS.ink} />
      )}
    </TouchableOpacity>
  );
}

function StatusBadge({stage}: {stage: string}) {
  const tone = statusTone(stage);
  return (
    <View style={[styles.statusBadge, {backgroundColor: tone.background}]}>
      <View style={[styles.statusDot, {backgroundColor: tone.color}]} />
      <Text style={[styles.statusLabel, {color: tone.color}]}>{stageLabel(stage)}</Text>
    </View>
  );
}

function TabButton({active, icon, label, onPress}: any) {
  return (
    <TouchableOpacity accessibilityRole="tab" onPress={onPress} style={styles.tabButton}>
      <View style={styles.tabLabelRow}>
        <Feather name={icon} size={17} color={active ? COLORS.ink : COLORS.muted} />
        <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{label}</Text>
      </View>
      <View style={[styles.tabIndicator, active && styles.tabIndicatorActive]} />
    </TouchableOpacity>
  );
}

function Stat({label, value, icon}: {label: string; value: string; icon: string}) {
  return (
    <View style={styles.stat}>
      <Feather name={icon} size={16} color={COLORS.muted} />
      <View>
        <Text style={styles.statValue} numberOfLines={1}>{value}</Text>
        <Text style={styles.statLabel}>{label}</Text>
      </View>
    </View>
  );
}

function ToggleRow({label, detail, value, disabled, onValueChange}: any) {
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleCopy}>
        <Text style={styles.toggleLabel}>{label}</Text>
        {detail ? <Text style={styles.toggleDetail}>{detail}</Text> : null}
      </View>
      <Switch
        disabled={disabled}
        onValueChange={onValueChange}
        trackColor={{false: '#C9CDD1', true: '#91C9BC'}}
        thumbColor={value ? COLORS.green : '#FFFFFF'}
        value={value}
      />
    </View>
  );
}

function ProgressPanel({title, progress, actionLabel, onAction}: any) {
  return (
    <View style={styles.progressPanel}>
      <View style={styles.progressHeading}>
        <Text style={styles.progressTitle} numberOfLines={1}>{title}</Text>
        <Text style={styles.progressValue}>{progress}%</Text>
      </View>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, {width: `${Math.max(0, Math.min(100, progress))}%`}]} />
      </View>
      {onAction ? (
        <TouchableOpacity onPress={onAction} style={styles.progressAction}>
          <Text style={styles.progressActionText}>{actionLabel}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export default function App({query = ''}: NativeProps) {
  const launch = useMemo(() => parseQuery(query), [query]);
  const session = useMemo(
    () => createRecorderBleSession({
      mac: launch.mac || launch.macAddress || '',
      deviceId: launch.deviceId || '',
      deviceName: launch.device_name || launch.modelName || 'rec-demo',
      broadcastData: launch.broadcastData || '',
      connected: String(launch.connectStatus || '') === '1',
    }),
    [launch.broadcastData, launch.connectStatus, launch.deviceId, launch.device_name, launch.mac, launch.macAddress, launch.modelName],
  );
  const [device, setDevice] = useState(session.snapshot());
  const [pending, setPending] = useState('initialize');
  const [notice, setNotice] = useState<Notice>(null);
  const [activeTab, setActiveTab] = useState<Tab>('record');
  const [otaVersion, setOtaVersion] = useState('T0.0.72');
  const [elapsed, setElapsed] = useState(0);
  const mountedRef = useRef(true);
  const recordingStartedAtRef = useRef<number | null>(null);

  const showError = useCallback((error: any) => {
    if (!mountedRef.current) return;
    const code = String(error?.code || error?.message || 'UNKNOWN');
    const details = Number(error?.details);
    const detailedText = Number.isInteger(details) ? ERROR_DETAIL_LABELS[code]?.[details] : undefined;
    const text = code === 'RECORD_START_REJECTED' && Number.isInteger(details)
      ? RECORD_START_ERROR_LABELS[details] || `设备无法开始录音（错误码 ${details}）`
      : detailedText || ERROR_LABELS[code] || '操作没有完成，请重试';
    setNotice({kind: 'error', text});
  }, []);

  const run = useCallback(async (name: string, action: () => Promise<any>, success?: string) => {
    if (pending) return;
    setPending(name);
    setNotice(null);
    try {
      await action();
      if (mountedRef.current && success) setNotice({kind: 'success', text: success});
    } catch (error) {
      showError(error);
    } finally {
      if (mountedRef.current) setPending('');
    }
  }, [pending, showError]);

  useEffect(() => {
    mountedRef.current = true;
    session.start();
    const removeState = session.onStateChange(setDevice);
    notifyPanelReady(launch.deviceId || '');
    const timer = setTimeout(async () => {
      try {
        await session.initialize();
      } catch (error) {
        showError(error);
      } finally {
        if (mountedRef.current) setPending('');
      }
    }, 1000);
    return () => {
      mountedRef.current = false;
      clearTimeout(timer);
      removeState();
      session.stop();
    };
  }, [launch.deviceId, session, showError]);

  const stateCode = Number(device.status?.state ?? 0);
  const recordingMode = device.recording?.mode ||
    (stateCode === 0x1003 ? 'recording' : stateCode === 0x0002 ? 'paused' : 'idle');
  const ready = device.stage === 'ready' && device.authenticated;
  const wifiReady = Boolean(device.wifiTransport?.authenticated);
  const wifiApReady = Number(device.wifi?.wifiStatus) === 2 && [4, 5].includes(Number(device.wifi?.apStatus));
  const fileReady = ready || wifiReady;
  const visibleStage = wifiReady ? 'wifi-ready' : device.stage;
  const busy = Boolean(pending);
  const headerLoading = pending === 'initialize' || pending === 'refresh';
  const settings = device.settings;
  const files = Array.isArray(device.files) ? device.files : [];
  const transfer = device.transfer;
  const deviceLabel = device.deviceName || launch.device_name || launch.modelName || '录音卡';
  const snSuffix = /(\d{4})$/i.exec(deviceLabel)?.[1] || '----';

  useEffect(() => {
    setNotice(null);
  }, [activeTab]);

  useEffect(() => {
    if (recordingMode === 'idle') {
      recordingStartedAtRef.current = null;
      setElapsed(0);
      return;
    }
    if (!recordingStartedAtRef.current) recordingStartedAtRef.current = Date.now() - elapsed * 1000;
    if (recordingMode !== 'recording') return;
    const timer = setInterval(() => {
      const startedAt = recordingStartedAtRef.current || Date.now();
      setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [recordingMode]);

  const confirmUnbind = useCallback(() => {
    Alert.alert('解除绑定', '解除后设备可由其他账号重新绑定，本地录音不会删除。', [
      {text: '取消', style: 'cancel'},
      {text: '解除绑定', style: 'destructive', onPress: () => void run('unbind', () => session.unbind(false), '已发送解绑指令')},
    ]);
  }, [run, session]);

  const confirmFactoryReset = useCallback(() => {
    Alert.alert('恢复出厂设置', '设备将清除配置并格式化全部录音，此操作无法撤销。', [
      {text: '取消', style: 'cancel'},
      {text: '恢复出厂设置', style: 'destructive', onPress: () => void run('factory-reset', session.factoryReset)},
    ]);
  }, [run, session]);

  const chooseAndStartOta = useCallback(async () => {
    if (pending) return;
    try {
      const [selected] = await pick({allowMultiSelection: false});
      const [copy] = await keepLocalCopy({
        files: [{uri: selected.uri, fileName: selected.name || 'firmware.bin'}],
        destination: 'cachesDirectory',
      });
      if (copy.status !== 'success') throw new Error('OTA_FILE_READ_FAILED');
      await run('ota', () => session.startOta({
        path: copy.localUri,
        fileName: selected.name || 'firmware.bin',
        targetVersion: otaVersion,
      }));
    } catch (error: any) {
      if (!/cancel/i.test(String(error?.message || ''))) showError(error);
    }
  }, [otaVersion, pending, run, session, showError]);

  const noticeView = notice ? (
    <View style={[styles.notice, notice.kind === 'error' ? styles.noticeError : styles.noticeSuccess]}>
      <Feather name={notice.kind === 'error' ? 'alert-circle' : 'check-circle'} size={17}
        color={notice.kind === 'error' ? COLORS.red : COLORS.green} />
      <Text style={styles.noticeText}>{notice.text}</Text>
    </View>
  ) : null;

  const renderRecordTab = () => (
    <>
      <View style={styles.recordHero}>
        <View style={styles.heroTopline}>
          <View style={styles.recordStateRow}>
            <View style={[styles.recordDot, recordingMode === 'recording' && styles.recordDotActive]} />
            <Text style={styles.recordStateText}>
              {recordingMode === 'recording' ? '正在录音' : recordingMode === 'paused' ? '录音已暂停' : '准备就绪'}
            </Text>
          </View>
          <Text style={styles.sceneText}>
            {Number(settings?.recScene || 1) === 2 ? '电话录音' : '普通录音'}
          </Text>
        </View>
        <Text style={styles.timer}>{formatDuration(elapsed)}</Text>
        <View style={styles.waveform}>
          {WAVE_BARS.map((height, index) => (
            <View key={index} style={[
              styles.waveBar,
              {height: recordingMode === 'recording' ? height : 10},
              recordingMode === 'paused' && styles.waveBarPaused,
            ]} />
          ))}
        </View>
      </View>

      <View style={styles.transportBand}>
        {recordingMode === 'idle' ? (
          <TouchableOpacity
            accessibilityLabel="开始录音"
            disabled={!ready || busy}
            onPress={() => run('record', () => session.beginRecording(Number(settings?.recScene || 1)))}
            style={[styles.recordButtonOuter, (!ready || busy) && styles.disabled]}>
            <View style={styles.recordButtonInner} />
          </TouchableOpacity>
        ) : (
          <View style={styles.activeControls}>
            <TouchableOpacity
              accessibilityLabel={recordingMode === 'paused' ? '继续录音' : '暂停录音'}
              disabled={!ready || busy}
              onPress={() => recordingMode === 'paused'
                ? run('resume', () => session.resume(Number(settings?.recScene || 1)))
                : run('pause', session.pause)}
              style={styles.secondaryRoundButton}>
              <Feather name={recordingMode === 'paused' ? 'play' : 'pause'} size={25} color={COLORS.ink} />
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel="结束并保存"
              disabled={!ready || busy}
              onPress={() => run('stop', session.finishRecording, '录音已保存')}
              style={styles.stopButton}>
              <View style={styles.stopSquare} />
            </TouchableOpacity>
          </View>
        )}
        <Text style={styles.transportLabel}>
          {recordingMode === 'idle' ? '轻触开始录音' : recordingMode === 'paused' ? '继续或结束录音' : '暂停或结束录音'}
        </Text>
      </View>

      <View style={styles.statBand}>
        <Stat icon={device.battery?.charging ? 'zap' : 'battery'} label="设备电量"
          value={device.battery ? `${device.battery.level}%` : '--'} />
        <View style={styles.statDivider} />
        <Stat icon="hard-drive" label="剩余空间"
          value={device.storage ? formatStorage(device.storage.freeKb) : '--'} />
      </View>

      <View style={styles.sectionBand}>
        <Text style={styles.sectionTitle}>录音模式</Text>
        <View style={styles.segmented}>
          {[[0, '原声'], [1, '降噪']].map(([value, label]) => {
            const active = Number(settings?.recMode || 0) === value;
            return (
              <TouchableOpacity key={String(value)} disabled={!ready || busy || !settings}
                onPress={() => run('noise', () => session.updateSettings({recMode: value}))}
                style={[styles.segment, active && styles.segmentActive]}>
                <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <Text style={styles.fieldLabel}>录音场景</Text>
        <View style={styles.sceneGrid}>
          {[[1, '普通录音', 'mic'], [2, '电话录音', 'phone']].map(([value, label, icon]) => {
            const active = Number(settings?.recScene || 1) === value;
            return (
              <TouchableOpacity key={String(value)} disabled={!ready || busy || !settings}
                onPress={() => run('scene', () => session.updateSettings({recScene: value}))}
                style={[styles.sceneButton, active && styles.sceneButtonActive]}>
                <Feather name={String(icon)} size={19} color={active ? COLORS.red : COLORS.muted} />
                <Text style={[styles.sceneLabel, active && styles.sceneLabelActive]}>{label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <View style={styles.groupBox}>
          <ToggleRow label="静默录音" detail="减少设备在录音时的提示"
            value={Number(settings?.recSecret || 0) === 1}
            disabled={!ready || busy || !settings}
            onValueChange={(value: boolean) => void run('secret', () => session.updateSettings({recSecret: value ? 1 : 0}))} />
        </View>
      </View>
    </>
  );

  const renderFilesTab = () => (
    <View style={styles.pageBody}>
      <View style={styles.pageHeading}>
        <View>
          <Text style={styles.pageTitle}>我的录音</Text>
          <Text style={styles.pageSubtitle}>
            {device.wifiTransport?.authenticated
              ? `Wi-Fi 快速传输已连接${files.length ? ` · ${files.length} 条录音` : ''}`
              : files.length ? `设备中有 ${files.length} 条录音` : '录音保存在设备中'}
          </Text>
        </View>
        <TouchableOpacity accessibilityLabel="刷新文件列表" disabled={!fileReady || busy || Boolean(transfer)}
          onPress={() => run('files', session.readFiles, '录音列表已刷新')} style={styles.squareButton}>
          <Feather name="refresh-cw" size={19} color={COLORS.ink} />
        </TouchableOpacity>
      </View>

      {transfer ? (
        <ProgressPanel
          title={transfer.state === 'connecting'
            ? '正在连接录音卡 Wi-Fi'
            : `正在下载 ${recordingTitle(transfer.sessionId)}`}
          progress={transfer.progress}
          actionLabel="取消传输"
          onAction={transfer.state === 'connecting' ? undefined : () => void session.abortFileTransfer()} />
      ) : null}

      {files.length === 0 ? (
        <View style={styles.emptyState}>
          <View style={styles.emptyIcon}><Feather name="file-text" size={27} color={COLORS.muted} /></View>
          <Text style={styles.emptyTitle}>暂无录音文件</Text>
          <Text style={styles.emptySubtitle}>录音结束后，可在这里下载到手机</Text>
          <TouchableOpacity disabled={!fileReady || busy} onPress={() => run('files', session.readFiles, '录音列表已刷新')} style={styles.outlineButton}>
            <Text style={styles.outlineButtonText}>刷新列表</Text>
          </TouchableOpacity>
        </View>
      ) : files.map((file: any) => (
        <View key={String(file.sessionId)} style={styles.fileCard}>
          <View style={styles.fileIcon}><Feather name="headphones" size={20} color={COLORS.blue} /></View>
          <View style={styles.fileCopy}>
            <Text style={styles.fileName} numberOfLines={1}>{recordingTitle(file.sessionId)}</Text>
            <Text style={styles.fileMeta}>{recordingType(file.attribute)} · {formatStorage(Math.ceil(Number(file.size) / 1024))}</Text>
          </View>
          <TouchableOpacity accessibilityLabel="下载录音" disabled={!fileReady || busy || Boolean(transfer)}
            onPress={() => run('download', () => session.downloadFile(file), '录音已保存到手机')}
            style={styles.fileAction}>
            <Feather name="download" size={19} color={COLORS.blue} />
          </TouchableOpacity>
          <TouchableOpacity accessibilityLabel="删除录音" disabled={!fileReady || busy || Boolean(transfer)}
            onPress={() => Alert.alert('删除录音', `确定删除“${recordingTitle(file.sessionId)}”吗？删除后无法恢复。`, [
              {text: '取消', style: 'cancel'},
              {text: '删除', style: 'destructive', onPress: () => void run('delete', () => session.removeFile(file.sessionId))},
            ])} style={styles.fileAction}>
            <Feather name="trash-2" size={19} color={COLORS.red} />
          </TouchableOpacity>
        </View>
      ))}
    </View>
  );

  const renderDeviceTab = () => (
    <View style={styles.pageBody}>
      <View style={styles.deviceOverview}>
        <Image source={require('./assets/recorder-card.png')} resizeMode="contain" style={styles.productImage} />
        <View style={styles.deviceOverviewCopy}>
          <Text style={styles.deviceTitle} numberOfLines={1}>{deviceLabel}</Text>
          <Text style={styles.deviceSerial}>设备编号 ···· {snSuffix}</Text>
          <Text style={styles.deviceFirmware}>{device.identity?.firmwareVersion ? `软件版本 ${device.identity.firmwareVersion}` : '正在读取软件版本'}</Text>
        </View>
        <StatusBadge stage={visibleStage} />
      </View>

      <View style={styles.sectionBand}>
        <Text style={styles.sectionTitle}>连接设置</Text>
        <View style={styles.groupBox}>
          <ToggleRow label="设备 Wi-Fi"
            detail={wifiReady ? '手机已连接设备热点' : wifiApReady ? '热点已开启，等待手机连接' : '开启后手机可连接设备'}
            value={wifiApReady || wifiReady}
            disabled={busy || recordingMode !== 'idle' || (!ready && !wifiReady)}
            onValueChange={(value: boolean) => void run('wifi', () => session.setWifi(value))} />
          <ToggleRow label="允许电脑读取" detail="用数据线连接电脑后查看录音"
            value={device.usb ? Boolean(device.usb.enabled) : Number(device.status?.usbEnabled || 0) === 1} disabled={!ready || busy || recordingMode !== 'idle'}
            onValueChange={(value: boolean) => void run('usb', () => session.updateUsb(value))} />
          <ToggleRow label="禁止电脑读取" detail="开启后，电脑无法查看设备中的录音"
            value={device.privacy ? Boolean(device.privacy.enabled) : Number(device.status?.privacy || 0) === 1} disabled={!ready || busy}
            onValueChange={(value: boolean) => void run('privacy', () => session.updatePrivacy(value))} />
          <ToggleRow label="录音时关闭提示灯" detail="录音时不显示设备指示灯"
            value={Boolean(settings?.hiddenRecording)} disabled={!ready || busy}
            onValueChange={(value: boolean) => void run('light', () => session.setHiddenRecording(value))} />
        </View>
        <TouchableOpacity disabled={busy || (!ready && !wifiReady)}
          onPress={() => run('wifi-status', ready ? session.readWifiStatus : session.checkWifiConnection, 'Wi-Fi 状态已刷新')}
          style={styles.linkRow}>
          <Feather name="wifi" size={18} color={COLORS.blue} />
          <Text style={styles.linkLabel}>刷新 Wi-Fi 状态</Text>
          <Feather name="refresh-cw" size={17} color={COLORS.muted} />
        </TouchableOpacity>
        <TouchableOpacity disabled={!ready || busy}
          onPress={() => run('password', async () => {
            const result = await session.resetPassword();
            Alert.alert('设备 Wi-Fi 密码', result.password || '设备未返回密码');
          })} style={styles.linkRow}>
          <Feather name="key" size={18} color={COLORS.blue} />
          <Text style={styles.linkLabel}>查看设备 Wi-Fi 密码</Text>
          <Feather name="chevron-right" size={18} color={COLORS.muted} />
        </TouchableOpacity>
      </View>

      <View style={styles.sectionBand}>
        <Text style={styles.sectionTitle}>设备信息</Text>
        <View style={styles.infoList}>
          <View style={styles.infoRow}><Text style={styles.infoLabel}>设备状态</Text><Text style={styles.infoValue}>{STATE_LABELS[stateCode] || '待读取'}</Text></View>
          <View style={styles.infoRow}><Text style={styles.infoLabel}>设备地址</Text><Text style={styles.infoValue} numberOfLines={1}>{launch.mac || launch.macAddress || '--'}</Text></View>
          <View style={styles.infoRow}><Text style={styles.infoLabel}>通信版本</Text><Text style={styles.infoValue}>{device.protocolVersion == null ? '--' : String(device.protocolVersion)}</Text></View>
          <View style={styles.infoRow}><Text style={styles.infoLabel}>设备容量</Text><Text style={styles.infoValue}>{device.storage ? formatStorage(device.storage.totalKb) : '--'}</Text></View>
        </View>
      </View>

      <View style={styles.sectionBand}>
        <Text style={styles.sectionTitle}>设备软件更新</Text>
        <Text style={styles.fieldLabel}>升级后的版本号</Text>
        <TextInput autoCapitalize="characters" editable={ready && !busy && !device.ota}
          onChangeText={setOtaVersion} placeholder="T0.0.72" placeholderTextColor="#A1A5AA"
          style={styles.versionInput} value={otaVersion} />
        {device.ota ? (
          <ProgressPanel title={device.ota.fileName} progress={device.ota.progress}
            actionLabel="取消更新" onAction={device.ota.state !== 'complete' ? () => void session.cancelOta() : undefined} />
        ) : (
          <TouchableOpacity disabled={!ready || busy || recordingMode !== 'idle'}
            onPress={() => void chooseAndStartOta()} style={[styles.primaryButton, (!ready || busy) && styles.disabled]}>
            <Feather name="upload-cloud" size={19} color="#FFFFFF" />
            <Text style={styles.primaryButtonText}>选择升级文件</Text>
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.dangerBand}>
        <TouchableOpacity disabled={!ready || busy} onPress={confirmUnbind} style={styles.dangerRow}>
          <Text style={styles.dangerLabel}>从账号中移除设备</Text><Feather name="chevron-right" size={18} color={COLORS.muted} />
        </TouchableOpacity>
        <TouchableOpacity disabled={!ready || busy} onPress={confirmFactoryReset} style={styles.dangerRow}>
          <Text style={[styles.dangerLabel, {color: COLORS.red}]}>恢复出厂设置</Text><Feather name="chevron-right" size={18} color={COLORS.muted} />
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor={COLORS.surface} />
      <View style={styles.header}>
        <HeaderButton icon="arrow-left" label="返回" onPress={() => closePanel(launch.deviceId || '')} />
        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle}>AI 录音卡</Text>
          <StatusBadge stage={visibleStage} />
        </View>
        <HeaderButton icon="refresh-cw" label="刷新设备" loading={headerLoading} disabled={busy}
          onPress={() => run(
            'refresh',
            ready ? session.refresh : wifiReady ? session.checkWifiConnection : session.initialize,
            wifiReady && !ready ? 'Wi-Fi 连接正常' : undefined,
          )} />
      </View>
      <View accessibilityRole="tablist" style={styles.tabs}>
        <TabButton active={activeTab === 'record'} icon="mic" label="录音" onPress={() => setActiveTab('record')} />
        <TabButton active={activeTab === 'files'} icon="folder" label="文件" onPress={() => setActiveTab('files')} />
        <TabButton active={activeTab === 'device'} icon="settings" label="设备" onPress={() => setActiveTab('device')} />
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {noticeView}
        {activeTab === 'record' ? renderRecordTab() : activeTab === 'files' ? renderFilesTab() : renderDeviceTab()}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {flex: 1, backgroundColor: COLORS.surface},
  header: {height: 56, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.line},
  headerButton: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  headerCenter: {flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minWidth: 0},
  headerTitle: {fontSize: 18, lineHeight: 24, fontWeight: '700', color: COLORS.ink},
  statusBadge: {height: 24, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 6},
  statusDot: {width: 6, height: 6, borderRadius: 3},
  statusLabel: {fontSize: 11, lineHeight: 15, fontWeight: '600'},
  tabs: {height: 48, flexDirection: 'row', backgroundColor: COLORS.surface, borderBottomWidth: 1, borderBottomColor: COLORS.line},
  tabButton: {flex: 1, height: 48, justifyContent: 'flex-end', alignItems: 'center'},
  tabLabelRow: {height: 43, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6},
  tabLabel: {fontSize: 14, lineHeight: 20, color: COLORS.muted, fontWeight: '500'},
  tabLabelActive: {color: COLORS.ink, fontWeight: '700'},
  tabIndicator: {width: 28, height: 3, backgroundColor: 'transparent'},
  tabIndicatorActive: {backgroundColor: COLORS.red},
  content: {backgroundColor: COLORS.canvas, paddingBottom: 36, flexGrow: 1},
  notice: {marginHorizontal: 16, marginTop: 12, minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 6, borderWidth: 1},
  noticeError: {backgroundColor: COLORS.redSoft, borderColor: '#F4C9CD'},
  noticeSuccess: {backgroundColor: COLORS.greenSoft, borderColor: '#BFE2D8'},
  noticeText: {flex: 1, color: COLORS.ink, fontSize: 13, lineHeight: 19},
  recordHero: {height: 242, backgroundColor: COLORS.hero, paddingHorizontal: 20, paddingTop: 22, alignItems: 'center'},
  heroTopline: {width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  recordStateRow: {flexDirection: 'row', alignItems: 'center', gap: 7},
  recordDot: {width: 8, height: 8, borderRadius: 4, backgroundColor: '#656A70'},
  recordDotActive: {backgroundColor: COLORS.red},
  recordStateText: {color: '#F1F2F3', fontSize: 13, lineHeight: 18, fontWeight: '600'},
  sceneText: {color: '#AEB2B7', fontSize: 13, lineHeight: 18},
  timer: {marginTop: 35, color: '#FFFFFF', fontSize: 39, lineHeight: 48, fontWeight: '300', fontVariant: ['tabular-nums']},
  waveform: {height: 72, marginTop: 20, flexDirection: 'row', alignItems: 'center', gap: 5},
  waveBar: {width: 3, borderRadius: 2, backgroundColor: COLORS.red},
  waveBarPaused: {backgroundColor: '#888D92'},
  transportBand: {backgroundColor: COLORS.surface, minHeight: 142, paddingTop: 18, paddingBottom: 16, alignItems: 'center', borderBottomWidth: 1, borderBottomColor: COLORS.line},
  recordButtonOuter: {width: 78, height: 78, borderRadius: 39, borderWidth: 3, borderColor: COLORS.red, justifyContent: 'center', alignItems: 'center'},
  recordButtonInner: {width: 58, height: 58, borderRadius: 29, backgroundColor: COLORS.red},
  activeControls: {height: 78, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 28},
  secondaryRoundButton: {width: 58, height: 58, borderRadius: 29, backgroundColor: '#ECEEEF', alignItems: 'center', justifyContent: 'center'},
  stopButton: {width: 72, height: 72, borderRadius: 36, backgroundColor: COLORS.red, alignItems: 'center', justifyContent: 'center'},
  stopSquare: {width: 23, height: 23, borderRadius: 3, backgroundColor: '#FFFFFF'},
  transportLabel: {marginTop: 10, color: COLORS.muted, fontSize: 12, lineHeight: 17},
  statBand: {height: 82, backgroundColor: COLORS.surface, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 8, borderBottomColor: COLORS.canvas},
  stat: {flex: 1, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0},
  statValue: {fontSize: 15, lineHeight: 20, fontWeight: '700', color: COLORS.ink, maxWidth: 112},
  statLabel: {fontSize: 11, lineHeight: 16, color: COLORS.muted},
  statDivider: {width: 1, height: 30, backgroundColor: COLORS.line},
  sectionBand: {backgroundColor: COLORS.surface, paddingHorizontal: 16, paddingTop: 20, paddingBottom: 22, marginBottom: 8},
  sectionTitle: {fontSize: 17, lineHeight: 23, color: COLORS.ink, fontWeight: '700', marginBottom: 16},
  segmented: {height: 42, flexDirection: 'row', backgroundColor: '#EFF0F2', padding: 3, borderRadius: 6},
  segment: {flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 4},
  segmentActive: {backgroundColor: COLORS.surface},
  segmentText: {fontSize: 14, color: COLORS.muted, fontWeight: '500'},
  segmentTextActive: {color: COLORS.ink, fontWeight: '700'},
  fieldLabel: {fontSize: 13, lineHeight: 18, fontWeight: '600', color: COLORS.muted, marginTop: 20, marginBottom: 10},
  sceneGrid: {flexDirection: 'row', gap: 8},
  sceneButton: {flex: 1, height: 70, borderWidth: 1, borderColor: COLORS.line, borderRadius: 6, alignItems: 'center', justifyContent: 'center', gap: 6},
  sceneButtonActive: {borderColor: '#F2A8AC', backgroundColor: COLORS.redSoft},
  sceneLabel: {fontSize: 12, lineHeight: 16, color: COLORS.muted},
  sceneLabelActive: {color: COLORS.red, fontWeight: '700'},
  groupBox: {borderTopWidth: 1, borderBottomWidth: 1, borderColor: COLORS.line, marginTop: 18},
  toggleRow: {minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.line},
  toggleCopy: {flex: 1, minWidth: 0},
  toggleLabel: {fontSize: 15, lineHeight: 21, color: COLORS.ink, fontWeight: '600'},
  toggleDetail: {marginTop: 2, fontSize: 12, lineHeight: 17, color: COLORS.muted},
  pageBody: {paddingTop: 8},
  pageHeading: {backgroundColor: COLORS.surface, minHeight: 86, paddingHorizontal: 16, paddingVertical: 16, marginBottom: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  pageTitle: {fontSize: 20, lineHeight: 27, fontWeight: '700', color: COLORS.ink},
  pageSubtitle: {fontSize: 12, lineHeight: 17, color: COLORS.muted, marginTop: 3},
  squareButton: {width: 40, height: 40, borderRadius: 6, backgroundColor: '#EFF0F2', alignItems: 'center', justifyContent: 'center'},
  emptyState: {backgroundColor: COLORS.surface, minHeight: 340, paddingHorizontal: 24, alignItems: 'center', justifyContent: 'center'},
  emptyIcon: {width: 58, height: 58, borderRadius: 29, backgroundColor: '#EFF0F2', alignItems: 'center', justifyContent: 'center'},
  emptyTitle: {fontSize: 16, lineHeight: 22, fontWeight: '700', color: COLORS.ink, marginTop: 16},
  emptySubtitle: {fontSize: 13, lineHeight: 19, color: COLORS.muted, marginTop: 5, textAlign: 'center'},
  outlineButton: {height: 40, paddingHorizontal: 20, borderWidth: 1, borderColor: COLORS.line, borderRadius: 6, alignItems: 'center', justifyContent: 'center', marginTop: 20},
  outlineButtonText: {fontSize: 14, color: COLORS.ink, fontWeight: '600'},
  fileCard: {height: 76, marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 12, backgroundColor: COLORS.surface, borderRadius: 8, flexDirection: 'row', alignItems: 'center'},
  fileIcon: {width: 42, height: 42, borderRadius: 6, backgroundColor: '#EAF2F7', alignItems: 'center', justifyContent: 'center'},
  fileCopy: {flex: 1, minWidth: 0, marginLeft: 11},
  fileName: {fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.ink},
  fileMeta: {fontSize: 12, lineHeight: 17, color: COLORS.muted, marginTop: 2},
  fileAction: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  progressPanel: {marginHorizontal: 16, marginBottom: 10, padding: 14, backgroundColor: COLORS.surface, borderRadius: 8},
  progressHeading: {flexDirection: 'row', alignItems: 'center', gap: 12},
  progressTitle: {flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: COLORS.ink, fontWeight: '600'},
  progressValue: {fontSize: 13, lineHeight: 18, color: COLORS.blue, fontWeight: '700'},
  progressTrack: {height: 5, backgroundColor: '#E5E8EB', marginTop: 11, overflow: 'hidden', borderRadius: 3},
  progressFill: {height: 5, backgroundColor: COLORS.blue},
  progressAction: {alignSelf: 'flex-end', paddingTop: 12},
  progressActionText: {fontSize: 12, lineHeight: 17, color: COLORS.red, fontWeight: '600'},
  deviceOverview: {minHeight: 132, backgroundColor: COLORS.surface, paddingHorizontal: 16, paddingVertical: 16, marginBottom: 8, flexDirection: 'row', alignItems: 'center'},
  productImage: {width: 78, height: 100},
  deviceOverviewCopy: {flex: 1, minWidth: 0, marginLeft: 12, marginRight: 8},
  deviceTitle: {fontSize: 17, lineHeight: 23, fontWeight: '700', color: COLORS.ink},
  deviceSerial: {fontSize: 12, lineHeight: 17, color: COLORS.muted, marginTop: 5},
  deviceFirmware: {fontSize: 12, lineHeight: 17, color: COLORS.muted, marginTop: 2},
  linkRow: {height: 52, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.line},
  linkLabel: {flex: 1, fontSize: 14, lineHeight: 20, fontWeight: '600', color: COLORS.ink},
  infoList: {borderTopWidth: 1, borderColor: COLORS.line},
  infoRow: {minHeight: 48, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.line, gap: 18},
  infoLabel: {fontSize: 14, lineHeight: 20, color: COLORS.muted},
  infoValue: {flex: 1, minWidth: 0, textAlign: 'right', fontSize: 14, lineHeight: 20, color: COLORS.ink, fontWeight: '600'},
  versionInput: {height: 46, borderWidth: 1, borderColor: COLORS.line, borderRadius: 6, paddingHorizontal: 12, color: COLORS.ink, backgroundColor: COLORS.surface, fontSize: 14},
  primaryButton: {height: 46, borderRadius: 6, backgroundColor: COLORS.hero, marginTop: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8},
  primaryButtonText: {fontSize: 14, lineHeight: 20, color: '#FFFFFF', fontWeight: '700'},
  dangerBand: {backgroundColor: COLORS.surface, paddingHorizontal: 16, marginBottom: 8},
  dangerRow: {height: 54, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.line},
  dangerLabel: {flex: 1, fontSize: 14, lineHeight: 20, color: COLORS.ink, fontWeight: '600'},
  disabled: {opacity: 0.42},
});
