const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

const BLE_MODULE_KT = `package com.attendancetest.app.ble

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.BluetoothLeAdvertiser
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.ParcelUuid
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

class BleAttendanceModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    private const val MANUFACTURER_ID_META = 0xFFFE
    private const val MANUFACTURER_ID_SESSION = 0xFFFF
    private const val MAGIC_A: Byte = 'A'.code.toByte()
    private const val MAGIC_T: Byte = 'T'.code.toByte()
    private const val SAME_SLOT_THROTTLE_MS = 1200L
    private const val EVENT_BEACON = "BleBeaconDetected"
    private const val EVENT_STATE = "BleStateChanged"
  }

  private var advertiser: BluetoothLeAdvertiser? = null
  private var activeAdvertiseCallback: AdvertiseCallback? = null

  private var scanner: BluetoothLeScanner? = null
  private var activeScanCallback: ScanCallback? = null
  private var targetSectionFilter: String? = null

  private var lastEmittedKey: String? = null
  private var lastEmittedElapsedMs: Long = 0L

  private var stateReceiverRegistered = false

  private val bluetoothStateReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action != BluetoothAdapter.ACTION_STATE_CHANGED) return
      val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
      val label = when (state) {
        BluetoothAdapter.STATE_ON -> "POWERED_ON"
        BluetoothAdapter.STATE_OFF -> "POWERED_OFF"
        else -> return
      }
      if (label == "POWERED_OFF") {
        stopAdvertisingInternal()
        stopScanningInternal()
      }
      val map = Arguments.createMap().apply {
        putString("state", label)
      }
      emitEvent(EVENT_STATE, map)
    }
  }

  init {
    registerStateReceiver()
  }

  override fun getName(): String = "BleAttendance"

  private fun getBluetoothAdapter(): BluetoothAdapter? {
    val manager = reactContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    return manager?.adapter
  }

  private fun hasPermission(permission: String): Boolean =
    ContextCompat.checkSelfPermission(reactContext, permission) == PackageManager.PERMISSION_GRANTED

  private fun hasAdvertisePermission(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      hasPermission(Manifest.permission.BLUETOOTH_ADVERTISE)
    } else {
      true
    }
  }

  private fun hasScanPermission(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      hasPermission(Manifest.permission.BLUETOOTH_SCAN)
    } else {
      hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)
    }
  }

  private fun registerStateReceiver() {
    if (stateReceiverRegistered) return
    val filter = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        reactContext.registerReceiver(bluetoothStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        reactContext.registerReceiver(bluetoothStateReceiver, filter)
      }
      stateReceiverRegistered = true
    } catch (_: Exception) {
      // Ignore if receiver cannot be registered
    }
  }

  private fun emitEvent(eventName: String, params: com.facebook.react.bridge.WritableMap) {
    if (!reactContext.hasActiveReactInstance()) return
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(eventName, params)
  }

  private fun uuidToBytes(uuid: UUID): ByteArray {
    val buffer = ByteBuffer.allocate(16)
    buffer.putLong(uuid.mostSignificantBits)
    buffer.putLong(uuid.leastSignificantBits)
    return buffer.array()
  }

  private fun bytesToUuid(bytes: ByteArray): String? {
    if (bytes.size != 16) return null
    val buffer = ByteBuffer.wrap(bytes)
    val msb = buffer.long
    val lsb = buffer.long
    return UUID(msb, lsb).toString().lowercase()
  }

  private fun encodeSectionByte(section: String): Byte {
    val clean = section.trim()
    if (clean.isEmpty()) return '?'.code.toByte()
    return clean[0].code.toByte()
  }

  private fun decodeSectionByte(value: Byte): String {
    val ch = value.toInt().toChar()
    return if (ch == 'D') "DEMO" else ch.toString()
  }

  @SuppressLint("MissingPermission")
  private fun stopAdvertisingInternal() {
    val cb = activeAdvertiseCallback
    val adv = advertiser
    activeAdvertiseCallback = null
    if (cb != null && adv != null) {
      try {
        adv.stopAdvertising(cb)
      } catch (_: SecurityException) {
        // Permission revoked while running
      } catch (_: Exception) {
        // Adapter already off or torn down
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun stopScanningInternal() {
    val cb = activeScanCallback
    val scn = scanner
    activeScanCallback = null
    if (cb != null && scn != null) {
      try {
        scn.stopScan(cb)
      } catch (_: SecurityException) {
        // Permission revoked while running
      } catch (_: Exception) {
        // Adapter already off or torn down
      }
    }
  }

  @ReactMethod
  fun getBluetoothState(promise: Promise) {
    val adapter = getBluetoothAdapter()
    val result = Arguments.createMap()
    if (adapter == null) {
      result.putString("state", "UNSUPPORTED")
      result.putBoolean("canAdvertise", false)
      result.putInt("sdkInt", Build.VERSION.SDK_INT)
      promise.resolve(result)
      return
    }

    val isEnabled = try {
      adapter.isEnabled
    } catch (_: SecurityException) {
      false
    }
    val canAdv = try {
      isEnabled &&
        adapter.isMultipleAdvertisementSupported &&
        adapter.bluetoothLeAdvertiser != null
    } catch (_: Exception) {
      false
    }

    result.putString("state", if (isEnabled) "POWERED_ON" else "POWERED_OFF")
    result.putBoolean("canAdvertise", canAdv)
    result.putInt("sdkInt", Build.VERSION.SDK_INT)
    promise.resolve(result)
  }

  @SuppressLint("MissingPermission")
  @ReactMethod
  fun startAdvertising(
    serviceUuid: String,
    section: String,
    slotNumber: Int,
    sessionId: String,
    promise: Promise
  ) {
    if (!hasAdvertisePermission()) {
      promise.reject("PERMISSION_DENIED", "Bluetooth advertise permission is required.")
      return
    }

    val adapter = getBluetoothAdapter()
    if (adapter == null) {
      promise.reject("ADVERTISING_UNSUPPORTED", "This phone does not support Bluetooth LE.")
      return
    }
    if (!adapter.isEnabled) {
      promise.reject("BLUETOOTH_OFF", "Bluetooth is turned off. Please turn on Bluetooth.")
      return
    }

    val adv = adapter.bluetoothLeAdvertiser
    if (!adapter.isMultipleAdvertisementSupported || adv == null) {
      promise.reject(
        "ADVERTISING_UNSUPPORTED",
        "This phone cannot broadcast Bluetooth LE attendance codes."
      )
      return
    }

    val parsedServiceUuid: UUID
    val parsedSessionUuid: UUID
    try {
      parsedServiceUuid = UUID.fromString(serviceUuid.trim())
      parsedSessionUuid = UUID.fromString(sessionId.trim())
    } catch (_: IllegalArgumentException) {
      promise.reject("INVALID_UUID", "Invalid rotating room code or session ID format.")
      return
    }

    // Stop previous slot broadcast before starting the new rotating UUID
    stopAdvertisingInternal()

    val settings = AdvertiseSettings.Builder()
      .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
      .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
      .setConnectable(false)
      .setTimeout(0)
      .build()

    // Main ADV payload: 3B flags + 18B 128-bit Service UUID + 8B mfg(0xFFFE) = 29B <= 31B
    val metaPayload = byteArrayOf(
      MAGIC_A,
      MAGIC_T,
      encodeSectionByte(section),
      (slotNumber and 0xFF).toByte()
    )
    val advertiseData = AdvertiseData.Builder()
      .setIncludeDeviceName(false)
      .setIncludeTxPowerLevel(false)
      .addServiceUuid(ParcelUuid(parsedServiceUuid))
      .addManufacturerData(MANUFACTURER_ID_META, metaPayload)
      .build()

    // ScanResponse payload: 20B mfg(0xFFFF) holding 16B binary session UUID <= 31B
    val scanResponse = AdvertiseData.Builder()
      .setIncludeDeviceName(false)
      .setIncludeTxPowerLevel(false)
      .addManufacturerData(MANUFACTURER_ID_SESSION, uuidToBytes(parsedSessionUuid))
      .build()

    val settled = AtomicBoolean(false)
    val callback = object : AdvertiseCallback() {
      override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
        if (settled.compareAndSet(false, true)) {
          val map = Arguments.createMap().apply {
            putString("serviceUuid", parsedServiceUuid.toString().lowercase())
            putInt("slotNumber", slotNumber)
            putString("section", section)
          }
          promise.resolve(map)
        }
      }

      override fun onStartFailure(errorCode: Int) {
        activeAdvertiseCallback = null
        if (settled.compareAndSet(false, true)) {
          val reason = when (errorCode) {
            ADVERTISE_FAILED_DATA_TOO_LARGE -> "BLE packet too large."
            ADVERTISE_FAILED_TOO_MANY_ADVERTISERS -> "Too many BLE advertisers active on this phone."
            ADVERTISE_FAILED_ALREADY_STARTED -> "BLE broadcast is already active."
            ADVERTISE_FAILED_INTERNAL_ERROR -> "Bluetooth internal error while broadcasting."
            ADVERTISE_FAILED_FEATURE_UNSUPPORTED -> "BLE advertising is unsupported on this phone."
            else -> "BLE advertising failed (code $errorCode)."
          }
          promise.reject("ADVERTISE_FAILED", reason)
        }
      }
    }

    advertiser = adv
    activeAdvertiseCallback = callback

    try {
      adv.startAdvertising(settings, advertiseData, scanResponse, callback)
    } catch (e: SecurityException) {
      activeAdvertiseCallback = null
      if (settled.compareAndSet(false, true)) {
        promise.reject("PERMISSION_DENIED", e.message ?: "Bluetooth advertise permission denied.")
      }
    } catch (e: Exception) {
      activeAdvertiseCallback = null
      if (settled.compareAndSet(false, true)) {
        promise.reject("ADVERTISE_FAILED", e.message ?: "Failed to start BLE advertising.")
      }
    }
  }

  @ReactMethod
  fun stopAdvertising(promise: Promise) {
    stopAdvertisingInternal()
    promise.resolve(true)
  }

  @SuppressLint("MissingPermission")
  @ReactMethod
  fun startScanning(targetSection: String?, promise: Promise) {
    if (!hasScanPermission()) {
      promise.reject("PERMISSION_DENIED", "Bluetooth scan permission is required.")
      return
    }

    val adapter = getBluetoothAdapter()
    if (adapter == null) {
      promise.reject("SCANNING_UNSUPPORTED", "This phone does not support Bluetooth LE.")
      return
    }
    if (!adapter.isEnabled) {
      promise.reject("BLUETOOTH_OFF", "Bluetooth is turned off. Please turn on Bluetooth.")
      return
    }

    val scn = adapter.bluetoothLeScanner
    if (scn == null) {
      promise.reject("SCANNING_UNSUPPORTED", "Bluetooth LE scanner is unavailable on this phone.")
      return
    }

    stopScanningInternal()
    targetSectionFilter = targetSection?.trim()?.takeIf { it.isNotEmpty() }
    lastEmittedKey = null
    lastEmittedElapsedMs = 0L

    val settings = ScanSettings.Builder()
      .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
      .setReportDelay(0)
      .build()

    val callback = object : ScanCallback() {
      override fun onScanResult(callbackType: Int, result: ScanResult?) {
        if (result == null) return
        val record = result.scanRecord ?: return

        val meta = record.getManufacturerSpecificData(MANUFACTURER_ID_META) ?: return
        if (meta.size < 4 || meta[0] != MAGIC_A || meta[1] != MAGIC_T) return

        val beaconSection = decodeSectionByte(meta[2])
        val filter = targetSectionFilter
        if (filter != null && !beaconSection.equals(filter, ignoreCase = true)) {
          return
        }

        val slotNumber = meta[3].toInt() and 0xFF
        val serviceUuid = record.serviceUuids?.firstOrNull()?.uuid?.toString()?.lowercase()
          ?: return

        val sessionBytes = record.getManufacturerSpecificData(MANUFACTURER_ID_SESSION)
        val sessionId = if (sessionBytes != null) bytesToUuid(sessionBytes) else null

        val key = "$serviceUuid|$slotNumber"
        val nowElapsed = SystemClock.elapsedRealtime()
        if (key == lastEmittedKey && nowElapsed - lastEmittedElapsedMs < SAME_SLOT_THROTTLE_MS) {
          return
        }
        lastEmittedKey = key
        lastEmittedElapsedMs = nowElapsed

        val map = Arguments.createMap().apply {
          putString("roomCodeUuid", serviceUuid)
          if (sessionId != null) {
            putString("sessionId", sessionId)
          } else {
            putNull("sessionId")
          }
          putString("section", beaconSection)
          putInt("slotNumber", slotNumber)
          putInt("rssi", result.rssi)
          putDouble("detectedAt", System.currentTimeMillis().toDouble())
        }
        emitEvent(EVENT_BEACON, map)
      }

      override fun onScanFailed(errorCode: Int) {
        val map = Arguments.createMap().apply {
          putString("state", "SCAN_FAILED_$errorCode")
        }
        emitEvent(EVENT_STATE, map)
      }
    }

    scanner = scn
    activeScanCallback = callback

    try {
      scn.startScan(emptyList(), settings, callback)
      promise.resolve(true)
    } catch (e: SecurityException) {
      activeScanCallback = null
      promise.reject("PERMISSION_DENIED", e.message ?: "Bluetooth scan permission denied.")
    } catch (e: Exception) {
      activeScanCallback = null
      promise.reject("SCAN_FAILED", e.message ?: "Failed to start BLE scan.")
    }
  }

  @ReactMethod
  fun stopScanning(promise: Promise) {
    stopScanningInternal()
    promise.resolve(true)
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by React Native NativeEventEmitter
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by React Native NativeEventEmitter
  }

  override fun invalidate() {
    super.invalidate()
    stopAdvertisingInternal()
    stopScanningInternal()
    if (stateReceiverRegistered) {
      try {
        reactContext.unregisterReceiver(bluetoothStateReceiver)
      } catch (_: Exception) {
        // Ignore
      }
      stateReceiverRegistered = false
    }
  }
}
`;

const BLE_PACKAGE_KT = `package com.attendancetest.app.ble

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class BleAttendancePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(BleAttendanceModule(reactContext))

  override fun createViewManagers(
    reactContext: ReactApplicationContext
  ): List<ViewManager<*, *>> = emptyList()
}
`;

function ensurePermission(manifest, name, attrs = {}) {
  manifest['uses-permission'] = manifest['uses-permission'] || [];
  let entry = manifest['uses-permission'].find(
    item => item && item.$ && item.$['android:name'] === name
  );
  if (!entry) {
    entry = { $: { 'android:name': name } };
    manifest['uses-permission'].push(entry);
  }
  Object.entries(attrs).forEach(([k, v]) => {
    entry.$[k] = v;
  });
}

function withBleAttendanceModule(config) {
  // 1. Write pure-Kotlin BleAttendanceModule & BleAttendancePackage
  config = withDangerousMod(config, [
    'android',
    async modConfig => {
      const targetDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        'com',
        'attendancetest',
        'app',
        'ble'
      );
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'BleAttendanceModule.kt'), BLE_MODULE_KT, 'utf8');
      fs.writeFileSync(path.join(targetDir, 'BleAttendancePackage.kt'), BLE_PACKAGE_KT, 'utf8');
      return modConfig;
    },
  ]);

  // 2. Register BleAttendancePackage in MainApplication
  config = withMainApplication(config, modConfig => {
    let contents = modConfig.modResults.contents;
    const isKotlin = modConfig.modResults.language === 'kt';

    if (isKotlin) {
      const importLine = 'import com.attendancetest.app.ble.BleAttendancePackage';
      if (!contents.includes(importLine)) {
        contents = contents.replace(
          /(package\s+[\w.]+\s*\r?\n)/,
          `$1${importLine}\n`
        );
      }
      if (
        !contents.includes('add(BleAttendancePackage())') &&
        !contents.includes('packages.add(BleAttendancePackage())')
      ) {
        if (/PackageList\(this\)\.packages\.apply\s*\{/.test(contents)) {
          contents = contents.replace(
            /(PackageList\(this\)\.packages\.apply\s*\{)/,
            `$1\n          add(BleAttendancePackage())`
          );
        } else if (/val\s+packages\s*=\s*PackageList\(this\)\.packages/.test(contents)) {
          contents = contents.replace(
            /(val\s+packages\s*=\s*PackageList\(this\)\.packages)/,
            `$1\n            packages.add(BleAttendancePackage())`
          );
        }
      }
    } else {
      const importLine = 'import com.attendancetest.app.ble.BleAttendancePackage;';
      if (!contents.includes(importLine)) {
        contents = contents.replace(
          /(package\s+[\w.]+;\s*\r?\n)/,
          `$1${importLine}\n`
        );
      }
      if (!contents.includes('new BleAttendancePackage()')) {
        contents = contents.replace(
          /(List<ReactPackage>\s+packages\s*=\s*new\s+PackageList\(this\)\.getPackages\(\);)/,
          `$1\n          packages.add(new BleAttendancePackage());`
        );
      }
    }

    modConfig.modResults.contents = contents;
    return modConfig;
  });

  // 3. Configure AndroidManifest BLE permissions & hardware feature
  config = withAndroidManifest(config, modConfig => {
    const manifest = modConfig.modResults.manifest;
    manifest.$ = manifest.$ || {};
    if (!manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    }

    manifest['uses-feature'] = manifest['uses-feature'] || [];
    const hasBleFeature = manifest['uses-feature'].some(
      item => item && item.$ && item.$['android:name'] === 'android.hardware.bluetooth_le'
    );
    if (!hasBleFeature) {
      manifest['uses-feature'].push({
        $: {
          'android:name': 'android.hardware.bluetooth_le',
          'android:required': 'false',
        },
      });
    }

    ensurePermission(manifest, 'android.permission.BLUETOOTH', {
      'android:maxSdkVersion': '30',
    });
    ensurePermission(manifest, 'android.permission.BLUETOOTH_ADMIN', {
      'android:maxSdkVersion': '30',
    });
    ensurePermission(manifest, 'android.permission.ACCESS_FINE_LOCATION', {
      'android:maxSdkVersion': '30',
    });
    ensurePermission(manifest, 'android.permission.BLUETOOTH_SCAN', {
      'android:usesPermissionFlags': 'neverForLocation',
      'tools:targetApi': 's',
    });
    ensurePermission(manifest, 'android.permission.BLUETOOTH_ADVERTISE');
    ensurePermission(manifest, 'android.permission.BLUETOOTH_CONNECT');

    return modConfig;
  });

  return config;
}

module.exports = withBleAttendanceModule;
