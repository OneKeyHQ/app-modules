package cn.jiguang.core;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.provider.Settings;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class JCoreStorage {
    private static final AtomicLong CONTENT_GENERATION = new AtomicLong();
    private static final String PREFS_NAME = "cn.jiguang.sdk.clean.prefs";
    private static final String KEY_APP_KEY = "app_key";
    private static final String KEY_CHANNEL = "channel";
    private static final String KEY_UID = "uid";
    private static final String KEY_PASSWORD = "password";
    private static final String KEY_REG_ID = "registration_id";
    private static final String KEY_DEVICE_ID = "device_id";
    private static final String KEY_SERVER_REGISTERED = "server_registered";
    private static final String KEY_RETIRED_LEGACY_REGISTRATION_PREFIX = "legacy_registration_retired.";
    private static final String KEY_INACTIVE_REGISTRATION_PREFIX = "inactive_registration.";
    private static final String LEGACY_USER_PREFS = "cn.jiguang.sdk.user.profile";
    private static final String LEGACY_CONFIG_PREFS = "cn.jpush.preferences.v2";
    // JCore 5.2.0 uses this fixed format constant for both the AES key and IV.
    private static final String LEGACY_REGISTRATION_AES_KEY = "DFA84B10B7ACDD25";
    private static final String KEY_PUSH_STOPPED = "push_stopped";
    private static final String KEY_CONFIRMED_RESUME = "confirmed_push_resume_identity";
    private static final String KEY_PENDING_RESUME_APP_KEY = "pending_push_resume_app_key";
    private static final String UNCONFIGURED_RESUME_APP_KEY = "__jpush_unconfigured__";
    private static final String KEY_COLLECTION_AUTH = "collection_auth";
    private static final String KEY_DEBUG_MODE = "debug_mode";
    private static final String KEY_TAGS = "tags";
    private static final String KEY_ALIAS = "alias";
    private static final String KEY_PROPERTIES = "properties_json";
    private static final String KEY_MOBILE_NUMBER = "mobile_number";
    private static final String KEY_CONNECTED = "tcp_connected";
    private static final String KEY_COUNTRY_CODE = "country_code";
    private static final String KEY_LOCAL_LOG_ENABLED = "local_log_enabled";
    private static final String KEY_SIS_RAW_JSON = "sis_raw_json";
    private static final String KEY_SIS_IPS = "sis_ips_list";
    private static final String KEY_SIS_SSL_IPS = "sis_ssl_ips_list";
    private static final String KEY_SIS_UDP_IPS = "sis_udp_ips_list";
    private static final String KEY_SIS_HTTP_REPORT = "sis_http_report_list";
    private static final String KEY_SIS_HTTPS_REPORT = "sis_https_report_list";
    private static final String KEY_SIS_TCP_REPORT = "sis_tcp_report_list";
    private static final String KEY_SIS_CERT_VER = "sis_cert_ver";
    private static final String KEY_SIS_DATA_REPORT = "sis_data_report";
    private static final String KEY_FAILED_IPS = "sis_failed_ips";
    private static final String KEY_LAST_GOOD_IP = "sis_last_good_ip";
    private static final String KEY_THIRD_TOKEN_PREFIX = "third_token_";
    private static final String KEY_FCM_BOUND_IDENTITY = "fcm_bound_identity";
    private static final String KEY_LATEST_NOTIFICATION_NUM = "latest_notification_num";
    private static final String KEY_PUSH_TIME_CONFIGURED = "push_time_configured";
    private static final String KEY_PUSH_TIME_DAYS = "push_time_days";
    private static final String KEY_PUSH_TIME_START_HOUR = "push_time_start_hour";
    private static final String KEY_PUSH_TIME_END_HOUR = "push_time_end_hour";
    private static final String KEY_SILENCE_TIME_ENABLED = "silence_time_enabled";
    private static final String KEY_SILENCE_START_HOUR = "silence_start_hour";
    private static final String KEY_SILENCE_START_MIN = "silence_start_min";
    private static final String KEY_SILENCE_END_HOUR = "silence_end_hour";
    private static final String KEY_SILENCE_END_MIN = "silence_end_min";

    private static final AtomicInteger REQUEST_ID = new AtomicInteger(100);
    private static final Map<String, Object> MEMORY_FALLBACK = new ConcurrentHashMap<String, Object>();
    private static volatile Context sAppContext;
    private static volatile boolean sDebugMode = false;
    private static PushResumeClaim inFlightResume;
    private static String lastLegacyRegistrationCheck = "";

    static final class Registration {
        final long uid;
        final String password;
        final String id;
        final String deviceId;

        Registration(long uid, String password, String id, String deviceId) {
            this.uid = uid;
            this.password = password;
            this.id = id;
            this.deviceId = deviceId;
        }
    }

    static final class PushResumeClaim {
        final String identity;
        final long policyGeneration;

        PushResumeClaim(String identity, long policyGeneration) {
            this.identity = identity;
            this.policyGeneration = policyGeneration;
        }
    }

    private JCoreStorage() {
    }

    private static boolean isEmpty(String value) {
        return value == null || value.isEmpty();
    }

    public static void setAppContext(Context context) {
        if (context != null && sAppContext == null) {
            try {
                Context app = context.getApplicationContext();
                sAppContext = app != null ? app : context;
            } catch (Throwable ignored) {
                sAppContext = context;
            }
        }
    }

    public static Context getAppContext(Context fallback) {
        if (sAppContext != null) {
            return sAppContext;
        }
        if (fallback != null) {
            setAppContext(fallback);
            return sAppContext;
        }
        return null;
    }

    private static SharedPreferences prefs(Context context) {
        Context resolved = getAppContext(context);
        if (resolved == null) {
            return null;
        }
        try {
            return resolved.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        } catch (Throwable ignored) {
            return null;
        }
    }

    public static String getSpValue(Context context, String key, String defaultVal) {
        if (isEmpty(key)) {
            return defaultVal;
        }
        return getStringPref(context, key, defaultVal);
    }

    public static void putSpValue(Context context, String key, String value) {
        if (isEmpty(key)) {
            return;
        }
        putStringPref(context, key, value);
    }

    private static String getStringPref(Context context, String key, String defaultVal) {
        Object mem = MEMORY_FALLBACK.get(key);
        if (mem instanceof String) {
            return (String) mem;
        }
        SharedPreferences sp = prefs(context);
        if (sp != null) {
            try {
                String v = sp.getString(key, null);
                if (v != null) {
                    MEMORY_FALLBACK.put(key, v);
                    return v;
                }
            } catch (Throwable ignored) {
            }
        }
        return defaultVal;
    }

    private static void putStringPref(Context context, String key, String value) {
        String safe = value != null ? value : "";
        MEMORY_FALLBACK.put(key, safe);
        SharedPreferences sp = prefs(context);
        if (sp != null) {
            try {
                sp.edit().putString(key, safe).apply();
            } catch (Throwable ignored) {
            }
        }
    }

    private static long getLongPref(Context context, String key, long defaultVal) {
        Object mem = MEMORY_FALLBACK.get(key);
        if (mem instanceof Number) {
            return ((Number) mem).longValue();
        }
        SharedPreferences sp = prefs(context);
        if (sp != null) {
            try {
                long v = sp.getLong(key, Long.MIN_VALUE);
                if (v != Long.MIN_VALUE) {
                    MEMORY_FALLBACK.put(key, v);
                    return v;
                }
            } catch (Throwable ignored) {
            }
        }
        return defaultVal;
    }

    private static void putLongPref(Context context, String key, long value) {
        MEMORY_FALLBACK.put(key, value);
        SharedPreferences sp = prefs(context);
        if (sp != null) {
            try {
                sp.edit().putLong(key, value).apply();
            } catch (Throwable ignored) {
            }
        }
    }

    private static boolean getBooleanPref(Context context, String key, boolean defaultVal) {
        Object mem = MEMORY_FALLBACK.get(key);
        if (mem instanceof Boolean) {
            return (Boolean) mem;
        }
        SharedPreferences sp = prefs(context);
        if (sp != null) {
            try {
                return sp.getBoolean(key, defaultVal);
            } catch (Throwable ignored) {
            }
        }
        return defaultVal;
    }

    private static void putBooleanPref(Context context, String key, boolean value) {
        MEMORY_FALLBACK.put(key, value);
        SharedPreferences sp = prefs(context);
        if (sp != null) {
            try {
                sp.edit().putBoolean(key, value).apply();
            } catch (Throwable ignored) {
            }
        }
    }

    public static int nextRid() {
        int val = REQUEST_ID.incrementAndGet();
        if (val <= 0 || val >= 65535) {
            REQUEST_ID.set(100);
            return 100;
        }
        return val;
    }

    public static void setDebugMode(boolean debug) {
        sDebugMode = debug;
        putBooleanPref(null, KEY_DEBUG_MODE, debug);
    }

    public static boolean isDebugMode() {
        return getBooleanPref(null, KEY_DEBUG_MODE, sDebugMode);
    }

    public static synchronized void setCollectionAuth(Context context, boolean auth) {
        putBooleanPref(context, KEY_COLLECTION_AUTH, auth);
        if (!auth) {
            CONTENT_GENERATION.incrementAndGet();
        }
    }

    public static long getContentGeneration() {
        return CONTENT_GENERATION.get();
    }

    public static boolean isCollectionAuth(Context context) {
        return getBooleanPref(context, KEY_COLLECTION_AUTH, true);
    }

    public static String getAppKey(Context context) {
        Object cached = MEMORY_FALLBACK.get(KEY_APP_KEY);
        if (cached instanceof String && !isEmpty((String) cached)) return (String) cached;
        return loadAppKey(context);
    }

    private static synchronized String loadAppKey(Context context) {
        String cached = getStringPref(context, KEY_APP_KEY, "");
        if (!isEmpty(cached)) {
            return cached;
        }
        Context resolved = getAppContext(context);
        if (resolved != null) {
            try {
                ApplicationInfo info = resolved.getPackageManager()
                    .getApplicationInfo(resolved.getPackageName(), PackageManager.GET_META_DATA);
                Bundle meta = info != null ? info.metaData : null;
                if (meta != null) {
                    String key = meta.getString("JPUSH_APPKEY");
                    if (!isEmpty(key)) {
                        if (key.contains("=")) {
                            key = key.substring(key.indexOf('=') + 1).trim();
                        }
                        putStringPref(context, KEY_APP_KEY, key);
                        return key;
                    }
                }
            } catch (Throwable ignored) {
            }
        }
        return "";
    }

    public static synchronized void setAppKey(Context context, String appKey) {
        if (!isEmpty(appKey)) {
            String previousAppKey = getStringPref(context, KEY_APP_KEY, "");
            String pending = getStringPref(context, KEY_PENDING_RESUME_APP_KEY, "");
            if (UNCONFIGURED_RESUME_APP_KEY.equals(pending)) {
                putStringPref(context, KEY_PENDING_RESUME_APP_KEY, appKey);
            } else if (!pending.isEmpty() && !pending.equals(appKey)) {
                clearPendingPushResume(context);
            }
            if (!previousAppKey.isEmpty() && !previousAppKey.equalsIgnoreCase(appKey)) {
                lastLegacyRegistrationCheck = "";
                persistRegistration(context, null, "", appKey);
            } else {
                putStringPref(context, KEY_APP_KEY, appKey);
            }
        }
    }

    public static String getChannel(Context context) {
        String cached = getStringPref(context, KEY_CHANNEL, "");
        if (!isEmpty(cached)) {
            return cached;
        }
        Context resolved = getAppContext(context);
        if (resolved != null) {
            try {
                ApplicationInfo info = resolved.getPackageManager()
                    .getApplicationInfo(resolved.getPackageName(), PackageManager.GET_META_DATA);
                Bundle meta = info != null ? info.metaData : null;
                if (meta != null) {
                    String channel = meta.getString("JPUSH_CHANNEL");
                    if (!isEmpty(channel)) {
                        return channel;
                    }
                }
            } catch (Throwable ignored) {
            }
        }
        return "developer-default";
    }

    public static void setChannel(Context context, String channel) {
        if (channel != null) {
            putStringPref(context, KEY_CHANNEL, channel);
        }
    }

    public static void setCountryCode(Context context, String countryCode) {
        String normalized = JCoreCountryCode.normalize(countryCode);
        if (normalized.isEmpty() && countryCode != null && !countryCode.trim().isEmpty()) return;
        putStringPref(context, KEY_COUNTRY_CODE, normalized);
    }

    public static String getCountryCode(Context context) {
        return getStringPref(context, KEY_COUNTRY_CODE, "");
    }

    public static void enableSDKLocalLog(Context context, boolean enable, boolean uploadToServer) {
        // Deprecated: logs are forwarded directly to OneKeyLog without in-memory buffering.
        putBooleanPref(context, KEY_LOCAL_LOG_ENABLED, false);
    }

    public static boolean isLocalLogEnabled(Context context) {
        return false;
    }

    public static void appendLocalLog(String line) {
    }

    public static String readNewLogs(Context context) {
        return "";
    }

    public static synchronized void ensureRegistration(Context context) {
        String deviceId = getStringPref(context, KEY_DEVICE_ID, "");
        if (!isEmpty(deviceId)) {
            return;
        }

        Context resolved = getAppContext(context);
        String seed = "";
        if (resolved != null) {
            try {
                seed = Settings.Secure.getString(resolved.getContentResolver(), Settings.Secure.ANDROID_ID);
            } catch (Throwable ignored) {
            }
        }
        if (isEmpty(seed)) {
            seed = UUID.randomUUID().toString();
        }
        String hash = JCoreCrypto.md5Hex(getAppKey(context) + ":" + seed);
        deviceId = hash.substring(0, Math.min(24, hash.length()));
        putStringPref(context, KEY_DEVICE_ID, deviceId);
    }

    public static synchronized void updateRegistration(Context context, long uid, String password, String regId) {
        updateRegistration(context, uid, password, regId, null);
    }

    public static synchronized void updateRegistration(
        Context context,
        long uid,
        String password,
        String regId,
        String deviceId
    ) {
        if (uid > 0L) {
            putLongPref(context, KEY_UID, uid);
        }
        if (!isEmpty(password)) {
            putStringPref(context, KEY_PASSWORD, password);
        }
        if (!isEmpty(regId)) {
            putStringPref(context, KEY_REG_ID, regId);
        }
        if (!isEmpty(deviceId)) {
            putStringPref(context, KEY_DEVICE_ID, deviceId);
        }
    }

    public static synchronized void clearRegistration(Context context) {
        persistRegistration(context, null, getAppKey(context), null);
    }

    static synchronized boolean clearRegistrationForAppKey(Context context, String appKey) {
        if (!appKey.equals(getAppKey(context))) return false;
        clearRegistration(context);
        return true;
    }

    static synchronized boolean commitServerRegistration(Context context, String appKey, Registration registration) {
        if (!appKey.equals(getAppKey(context)) || !isCompleteRegistration(registration.uid, registration.password, registration.id)) {
            return false;
        }
        persistRegistration(context, registration, appKey, null);
        return true;
    }

    static synchronized Registration loadRegistrationForLogin(Context context, String appKey) {
        if (!appKey.equals(getAppKey(context))) return null;
        migrateLegacyRegistrationIfNeeded(context);
        return isServerRegistered(context) ? readSourceRegistration(context) : null;
    }

    public static synchronized void migrateLegacyRegistrationIfNeeded(Context context) {
        String appKey = getAppKey(context);
        Context app = getAppContext(context);
        if (app == null || appKey.isEmpty() || lastLegacyRegistrationCheck.equalsIgnoreCase(appKey)) {
            return;
        }
        lastLegacyRegistrationCheck = appKey;
        if (getBooleanPref(context, legacyRetiredKey(appKey), false)) return;
        Registration legacy = readLegacyRegistration(app, appKey);
        if (legacy != null) {
            persistRegistration(context, legacy, appKey, null);
        }
    }

    private static Registration readSourceRegistration(Context context) {
        long uid = getUid(context);
        String password = getPassword(context);
        String id = getRegistrationId(context);
        return isCompleteRegistration(uid, password, id)
            ? new Registration(uid, password, id, getStringPref(context, KEY_DEVICE_ID, "")) : null;
    }

    private static boolean isCompleteRegistration(long uid, String password, String id) {
        return uid > 0 && !isEmpty(password) && !password.trim().isEmpty() && !"null".equals(password)
            && !isEmpty(id) && !id.trim().isEmpty() && !"null".equals(id);
    }

    private static Registration readLegacyRegistration(Context context, String appKey) {
        try {
            SharedPreferences config = context.getSharedPreferences(LEGACY_CONFIG_PREFS, Context.MODE_PRIVATE);
            String encryptedAppKey = config.getString("device_config_appkey_n", "");
            String registeredAppKey = isEmpty(encryptedAppKey)
                ? config.getString("device_config_appkey", "")
                : decodeLegacyRegistrationValue(encryptedAppKey);
            if (!appKey.equalsIgnoreCase(registeredAppKey)) return null;

            SharedPreferences profile = context.getSharedPreferences(LEGACY_USER_PREFS, Context.MODE_PRIVATE);
            long uid = Long.parseLong(decodeLegacyRegistrationValue(profile.getString("key_uid_e", "")));
            String id = decodeLegacyRegistrationValue(profile.getString("key_rid_e", ""));
            String encryptedPassword = profile.getString("key_ww", "");
            String password = isEmpty(encryptedPassword)
                ? profile.getString("key_pwd", "")
                : decodeLegacyRegistrationValue(encryptedPassword);
            return isCompleteRegistration(uid, password, id) ? new Registration(uid, password, id, null) : null;
        } catch (RuntimeException unavailableOrInvalidPreferences) {
            return null;
        }
    }

    private static String decodeLegacyRegistrationValue(String value) {
        if (isEmpty(value) || value.length() > 4096 || value.length() % 4 != 0
            || !value.matches("[A-Za-z0-9+/]+={0,2}")) {
            return "";
        }
        byte[] plain = JCoreCrypto.aesCbcDecrypt(JCoreCrypto.base64Decode(value),
            LEGACY_REGISTRATION_AES_KEY, LEGACY_REGISTRATION_AES_KEY, 16);
        return new String(plain, StandardCharsets.UTF_8);
    }

    private static String legacyRetiredKey(String appKey) {
        return KEY_RETIRED_LEGACY_REGISTRATION_PREFIX + appKey.toLowerCase(Locale.ROOT);
    }

    private static String inactiveRegistrationKey(String appKey) {
        return KEY_INACTIVE_REGISTRATION_PREFIX + appKey.toLowerCase(Locale.ROOT);
    }

    private static Registration readInactiveRegistration(Context context, String key) {
        String saved = getStringPref(context, key, "");
        if (saved.isEmpty()) return null;
        try {
            JSONArray fields = new JSONArray(saved);
            long uid = fields.optLong(0);
            String password = fields.optString(1);
            String id = fields.optString(2);
            return isCompleteRegistration(uid, password, id) ? new Registration(uid, password, id, fields.optString(3)) : null;
        } catch (JSONException invalidRegistration) {
            return null;
        }
    }

    private static void persistRegistration(Context context, Registration registration, String retiredAppKey, String nextAppKey) {
        String outgoingKey = null;
        String outgoingSnapshot = null;
        String incomingKey = null;
        if (nextAppKey != null) {
            outgoingKey = inactiveRegistrationKey(getAppKey(context));
            incomingKey = inactiveRegistrationKey(nextAppKey);
            Registration outgoing = isServerRegistered(context) ? readSourceRegistration(context) : null;
            if (outgoing != null) {
                outgoingSnapshot = new JSONArray().put(outgoing.uid).put(outgoing.password)
                    .put(outgoing.id).put(outgoing.deviceId).toString();
            }
            registration = readInactiveRegistration(context, incomingKey);
        }
        long uid = registration != null ? registration.uid : 0L;
        String password = registration != null ? registration.password : "";
        String id = registration != null ? registration.id : "";
        String deviceId = registration != null ? registration.deviceId : null;
        String retiredKey = retiredAppKey.isEmpty() ? null : legacyRetiredKey(retiredAppKey);
        SharedPreferences shared = prefs(context);
        if (shared != null) {
            SharedPreferences.Editor editor = shared.edit();
            editor.putLong(KEY_UID, uid);
            editor.putString(KEY_PASSWORD, password);
            editor.putString(KEY_REG_ID, id);
            editor.putBoolean(KEY_SERVER_REGISTERED, registration != null);
            editor.putString(KEY_FCM_BOUND_IDENTITY, "");
            if (nextAppKey != null) {
                if (outgoingSnapshot != null) editor.putString(outgoingKey, outgoingSnapshot);
                else editor.remove(outgoingKey);
                editor.remove(incomingKey);
                if (isEmpty(deviceId)) editor.remove(KEY_DEVICE_ID);
                editor.putString(KEY_APP_KEY, nextAppKey);
            }
            if (!isEmpty(deviceId)) editor.putString(KEY_DEVICE_ID, deviceId);
            if (retiredKey != null) editor.putBoolean(retiredKey, true);
            editor.apply();
        }
        MEMORY_FALLBACK.put(KEY_UID, uid);
        MEMORY_FALLBACK.put(KEY_PASSWORD, password);
        MEMORY_FALLBACK.put(KEY_REG_ID, id);
        MEMORY_FALLBACK.put(KEY_SERVER_REGISTERED, registration != null);
        MEMORY_FALLBACK.put(KEY_FCM_BOUND_IDENTITY, "");
        if (nextAppKey != null) {
            if (outgoingSnapshot != null) MEMORY_FALLBACK.put(outgoingKey, outgoingSnapshot);
            else MEMORY_FALLBACK.remove(outgoingKey);
            MEMORY_FALLBACK.remove(incomingKey);
            if (isEmpty(deviceId)) MEMORY_FALLBACK.remove(KEY_DEVICE_ID);
            MEMORY_FALLBACK.put(KEY_APP_KEY, nextAppKey);
        }
        if (!isEmpty(deviceId)) MEMORY_FALLBACK.put(KEY_DEVICE_ID, deviceId);
        if (retiredKey != null) MEMORY_FALLBACK.put(retiredKey, true);
    }

    public static synchronized boolean isServerRegistered(Context context) {
        return getBooleanPref(context, KEY_SERVER_REGISTERED, false);
    }

    public static synchronized void setServerRegistered(Context context, boolean registered) {
        putBooleanPref(context, KEY_SERVER_REGISTERED, registered);
    }

    public static synchronized long getUid(Context context) {
        return getLongPref(context, KEY_UID, 0L);
    }

    public static synchronized String getPassword(Context context) {
        return getStringPref(context, KEY_PASSWORD, "");
    }

    public static synchronized String getRegistrationId(Context context) {
        return getStringPref(context, KEY_REG_ID, "");
    }

    public static synchronized String getDeviceId(Context context) {
        ensureRegistration(context);
        return getStringPref(context, KEY_DEVICE_ID, "");
    }

    public static boolean isPushStopped(Context context) {
        return getBooleanPref(context, KEY_PUSH_STOPPED, false);
    }

    public static synchronized void setPushStopped(Context context, boolean stopped) {
        putBooleanPref(context, KEY_PUSH_STOPPED, stopped);
        if (stopped) {
            putStringPref(context, KEY_CONFIRMED_RESUME, "");
            clearPendingPushResume(context);
            CONTENT_GENERATION.incrementAndGet();
        }
    }

    public static synchronized void resumePushLocally(Context context) {
        boolean stopped = isPushStopped(context);
        String appKey = getAppKey(context);
        if (!stopped) {
            if (appKey.isEmpty()) return;
            // Older installations can be locally enabled without a server acknowledgement.
            migrateLegacyRegistrationIfNeeded(context);
            String identity = currentRegistrationIdentity(context);
            if (!identity.isEmpty() && identity.equals(getStringPref(context, KEY_CONFIRMED_RESUME, ""))) return;
        }
        String pending = appKey.isEmpty() ? UNCONFIGURED_RESUME_APP_KEY : appKey;
        if (!pending.equals(getStringPref(context, KEY_PENDING_RESUME_APP_KEY, ""))) {
            putStringPref(context, KEY_PENDING_RESUME_APP_KEY, pending);
        }
        if (stopped) setPushStopped(context, false);
    }

    private static String currentRegistrationIdentity(Context context) {
        String appKey = getAppKey(context);
        long uid = getUid(context);
        String id = getRegistrationId(context);
        if (appKey.isEmpty() || uid <= 0 || id.isEmpty() || !isServerRegistered(context)) return "";
        return registrationIdentity(appKey, uid, id);
    }

    static synchronized PushResumeClaim claimPendingPushResume(Context context) {
        String pending = getStringPref(context, KEY_PENDING_RESUME_APP_KEY, "");
        if (pending.isEmpty() || !isCollectionAuth(context) || isPushStopped(context) || inFlightResume != null) {
            return null;
        }
        String appKey = getAppKey(context);
        if (appKey.isEmpty() || (!pending.equals(appKey) && !UNCONFIGURED_RESUME_APP_KEY.equals(pending))) {
            return null;
        }
        if (UNCONFIGURED_RESUME_APP_KEY.equals(pending)) {
            putStringPref(context, KEY_PENDING_RESUME_APP_KEY, appKey);
        }
        String identity = currentRegistrationIdentity(context);
        if (identity.isEmpty()) return null;
        inFlightResume = new PushResumeClaim(identity, getContentGeneration());
        return inFlightResume;
    }

    static synchronized boolean isPushResumeClaimCurrent(Context context, PushResumeClaim claim) {
        return claim != null && claim == inFlightResume && claim.policyGeneration == getContentGeneration()
            && claim.identity.equals(currentRegistrationIdentity(context)) && isCollectionAuth(context) && !isPushStopped(context);
    }

    static synchronized void completePushResume(Context context, PushResumeClaim claim, boolean acknowledged) {
        if (claim != inFlightResume) return;
        if (acknowledged && isPushResumeClaimCurrent(context, claim)) {
            putStringPref(context, KEY_CONFIRMED_RESUME, claim.identity);
            clearPendingPushResume(context);
        } else {
            inFlightResume = null;
        }
    }

    private static void clearPendingPushResume(Context context) {
        inFlightResume = null;
        if (!getStringPref(context, KEY_PENDING_RESUME_APP_KEY, "").isEmpty()) {
            putStringPref(context, KEY_PENDING_RESUME_APP_KEY, "");
        }
    }

    public static boolean isConnected(Context context) {
        return getBooleanPref(context, KEY_CONNECTED, false);
    }

    public static void setConnected(Context context, boolean connected) {
        putBooleanPref(context, KEY_CONNECTED, connected);
    }

    static final class SisConfig {
        final String rawJson;
        final JSONObject response;
        final Set<String> ips;
        final Set<String> sslIps;

        SisConfig(String rawJson, JSONObject response) {
            this.rawJson = rawJson;
            this.response = response;
            ips = readSisAddresses(response.optJSONArray("ips"), true);
            sslIps = readSisAddresses(response.optJSONArray("ssl_ips"), true);
        }

        String firstEndpoint() {
            if (!ips.isEmpty()) return ips.iterator().next();
            return sslIps.isEmpty() ? null : sslIps.iterator().next();
        }
    }

    static SisConfig parseSisConfig(String rawJson) {
        if (isEmpty(rawJson)) return null;
        try {
            return new SisConfig(rawJson, new JSONObject(rawJson));
        } catch (JSONException malformed) {
            return null;
        }
    }

    private static Set<String> readSisAddresses(JSONArray array, boolean validatePort) {
        Set<String> addresses = new LinkedHashSet<>();
        if (array == null) return addresses;
        for (int i = 0; i < array.length(); i++) {
            Object value = array.opt(i);
            if (!(value instanceof String)) continue;
            String address = ((String) value).trim();
            if (validatePort) {
                String endpoint = normalizeSisEndpoint(address);
                if (endpoint != null) addresses.add(endpoint);
            } else if (!address.isEmpty()) {
                addresses.add(address);
            }
        }
        return addresses;
    }

    static String[] splitHostPort(String ipPort) {
        if (ipPort == null) {
            return null;
        }
        String trimmed = ipPort.trim();
        int colon = trimmed.lastIndexOf(':');
        if (colon <= 0 || colon + 1 >= trimmed.length()) {
            return null;
        }
        String host = trimmed.substring(0, colon).trim();
        if (host.isEmpty() || host.indexOf(',') >= 0) {
            return null;
        }
        String portStr = trimmed.substring(colon + 1).trim();
        try {
            int port = Integer.parseInt(portStr);
            if (port > 0 && port <= 65535) {
                return new String[] { host, String.valueOf(port) };
            }
        } catch (NumberFormatException ignored) {
        }
        return null;
    }

    private static String normalizeSisEndpoint(String address) {
        String[] endpoint = splitHostPort(address);
        return endpoint == null ? null : endpoint[0] + ":" + endpoint[1];
    }

    private static Set<String> loadSisEndpoints(Context context, String key) {
        Set<String> endpoints = new LinkedHashSet<>();
        boolean failureHistory = KEY_FAILED_IPS.equals(key);
        for (String address : loadCsvList(context, key)) {
            String endpoint = normalizeSisEndpoint(address);
            if (endpoint == null) continue;
            if (failureHistory) endpoints.remove(endpoint);
            endpoints.add(endpoint);
        }
        return endpoints;
    }

    public static void saveSisConfig(Context context, String rawJson) {
        SisConfig config = parseSisConfig(rawJson);
        if (config != null) saveSisConfig(context, config, false);
    }

    static synchronized void saveSisConfig(Context context, SisConfig config, boolean clearEndpointFailures) {
        JSONObject response = config.response;
        putStringPref(context, KEY_SIS_RAW_JSON, config.rawJson);
        saveCsvSet(context, KEY_SIS_IPS, config.ips);
        saveCsvSet(context, KEY_SIS_SSL_IPS, config.sslIps);
        saveCsvSet(context, KEY_SIS_UDP_IPS, readSisAddresses(response.optJSONArray("sis_ips"), false));
        saveCsvSet(context, KEY_SIS_HTTP_REPORT, readSisAddresses(response.optJSONArray("http_report"), false));
        saveCsvSet(context, KEY_SIS_HTTPS_REPORT, readSisAddresses(response.optJSONArray("https_report"), false));
        saveCsvSet(context, KEY_SIS_TCP_REPORT, readSisAddresses(response.optJSONArray("tcp_report"), false));
        putLongPref(context, KEY_SIS_CERT_VER, response.optInt("cert_ver", 1));
        Object dataReport = response.opt("data_report");
        putBooleanPref(context, KEY_SIS_DATA_REPORT, Boolean.TRUE.equals(dataReport)
            || (dataReport instanceof Number && ((Number) dataReport).doubleValue() == 1));
        if (clearEndpointFailures) {
            Set<String> failures = loadSisEndpoints(context, KEY_FAILED_IPS);
            failures.removeAll(config.ips);
            failures.removeAll(config.sslIps);
            saveCsvSet(context, KEY_FAILED_IPS, failures);
        }
    }

    public static void resetSisCache(Context context) {
        putStringPref(context, KEY_SIS_RAW_JSON, "");
        putStringPref(context, KEY_SIS_IPS, "");
        putStringPref(context, KEY_SIS_SSL_IPS, "");
        putStringPref(context, KEY_SIS_UDP_IPS, "");
        putStringPref(context, KEY_LAST_GOOD_IP, "");
        putStringPref(context, KEY_FAILED_IPS, "");
    }

    public static List<String> getSisSslIps(Context context) {
        return new ArrayList<>(loadSisEndpoints(context, KEY_SIS_SSL_IPS));
    }

    public static List<String> getSisIps(Context context) {
        return new ArrayList<>(loadSisEndpoints(context, KEY_SIS_IPS));
    }

    public static List<String> getSisUdpIps(Context context) {
        return loadCsvList(context, KEY_SIS_UDP_IPS);
    }

    public static List<String> getSisHttpReportIps(Context context) {
        return loadCsvList(context, KEY_SIS_HTTP_REPORT);
    }

    public static List<String> getSisHttpsReportIps(Context context) {
        return loadCsvList(context, KEY_SIS_HTTPS_REPORT);
    }

    public static int getSisCertVer(Context context) {
        return (int) getLongPref(context, KEY_SIS_CERT_VER, 1L);
    }

    public static boolean getSisDataReport(Context context) {
        return getBooleanPref(context, KEY_SIS_DATA_REPORT, false);
    }

    public static void setLastGoodIp(Context context, String ipPort) {
        putStringPref(context, KEY_LAST_GOOD_IP, normalizeSisEndpoint(ipPort));
    }

    public static String getLastGoodIp(Context context) {
        String endpoint = normalizeSisEndpoint(getStringPref(context, KEY_LAST_GOOD_IP, ""));
        return endpoint == null ? "" : endpoint;
    }

    public static synchronized void recordFailedIp(Context context, String ipPort) {
        String endpoint = normalizeSisEndpoint(ipPort);
        if (endpoint == null) {
            return;
        }
        Set<String> set = loadSisEndpoints(context, KEY_FAILED_IPS);
        set.remove(endpoint);
        set.add(endpoint);
        while (set.size() > 32) {
            String oldest = set.iterator().next();
            set.remove(oldest);
        }
        saveCsvSet(context, KEY_FAILED_IPS, set);
    }

    public static synchronized void removeFailedIp(Context context, String ipPort) {
        String endpoint = normalizeSisEndpoint(ipPort);
        if (endpoint == null) {
            return;
        }
        Set<String> set = loadSisEndpoints(context, KEY_FAILED_IPS);
        if (set.remove(endpoint)) {
            saveCsvSet(context, KEY_FAILED_IPS, set);
        }
    }

    public static synchronized List<String> getFailedIps(Context context) {
        return new ArrayList<>(loadSisEndpoints(context, KEY_FAILED_IPS));
    }

    public static synchronized void clearFailedIps(Context context) {
        putStringPref(context, KEY_FAILED_IPS, "");
    }

    private static void saveCsvSet(Context context, String key, Collection<String> items) {
        if (items == null || items.isEmpty()) {
            putStringPref(context, key, "");
            return;
        }
        StringBuilder sb = new StringBuilder();
        for (String item : items) {
            if (isEmpty(item)) {
                continue;
            }
            if (sb.length() > 0) {
                sb.append(',');
            }
            sb.append(item.trim());
        }
        putStringPref(context, key, sb.toString());
    }

    private static List<String> loadCsvList(Context context, String key) {
        String raw = getStringPref(context, key, "");
        if (isEmpty(raw)) {
            return Collections.emptyList();
        }
        String[] parts = raw.split(",");
        List<String> out = new ArrayList<String>(parts.length);
        for (String p : parts) {
            String trimmed = p.trim();
            if (!trimmed.isEmpty()) {
                out.add(trimmed);
            }
        }
        return out;
    }

    public static void saveThirdToken(Context context, byte platform, String token) {
        putStringPref(context, KEY_THIRD_TOKEN_PREFIX + (platform & 0xFF), token != null ? token : "");
    }

    static synchronized void saveAcknowledgedThirdToken(Context context, byte platform, String token,
        String appKey, long uid, String registrationId) {
        if (!appKey.equals(getAppKey(context)) || uid != getUid(context)
            || !registrationId.equals(getRegistrationId(context))) return;
        saveThirdToken(context, platform, token);
        if (platform == 8) {
            putStringPref(context, KEY_FCM_BOUND_IDENTITY, isEmpty(token) ? "" : registrationIdentity(appKey, uid, registrationId));
        }
    }

    static synchronized boolean hasBoundFcmToken(Context context) {
        long uid = getUid(context);
        String registrationId = getRegistrationId(context);
        return uid > 0 && !registrationId.isEmpty() && !getThirdToken(context, (byte) 8).isEmpty()
            && registrationIdentity(getAppKey(context), uid, registrationId)
                .equals(getStringPref(context, KEY_FCM_BOUND_IDENTITY, ""));
    }

    private static String registrationIdentity(String appKey, long uid, String registrationId) {
        return appKey + ":" + uid + ":" + registrationId;
    }

    public static String getThirdToken(Context context, byte platform) {
        return getStringPref(context, KEY_THIRD_TOKEN_PREFIX + (platform & 0xFF), "");
    }

    @SuppressWarnings("unchecked")
    public static Set<String> getTags(Context context) {
        Object mem = MEMORY_FALLBACK.get(KEY_TAGS);
        if (mem instanceof Set) {
            return new HashSet<String>((Set<String>) mem);
        }
        SharedPreferences sp = prefs(context);
        if (sp != null) {
            try {
                Set<String> saved = sp.getStringSet(KEY_TAGS, null);
                if (saved != null) {
                    return new HashSet<String>(saved);
                }
            } catch (Throwable ignored) {
            }
        }
        return new HashSet<String>();
    }

    public static void saveTags(Context context, Set<String> tags) {
        Set<String> copy = tags != null ? new HashSet<String>(tags) : Collections.<String>emptySet();
        MEMORY_FALLBACK.put(KEY_TAGS, copy);
        SharedPreferences sp = prefs(context);
        if (sp != null) {
            try {
                sp.edit().putStringSet(KEY_TAGS, copy).apply();
            } catch (Throwable ignored) {
            }
        }
    }

    public static String getAlias(Context context) {
        return getStringPref(context, KEY_ALIAS, "");
    }

    public static void saveAlias(Context context, String alias) {
        putStringPref(context, KEY_ALIAS, alias != null ? alias : "");
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> getProperties(Context context) {
        Object mem = MEMORY_FALLBACK.get(KEY_PROPERTIES);
        if (mem instanceof Map) {
            return new HashMap<String, Object>((Map<String, Object>) mem);
        }
        Map<String, Object> result = new HashMap<String, Object>();
        String raw = getStringPref(context, KEY_PROPERTIES, "");
        if (isEmpty(raw)) {
            return result;
        }
        try {
            JSONObject json = new JSONObject(raw);
            Iterator<String> keys = json.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                result.put(k, json.opt(k));
            }
        } catch (Throwable ignored) {
        }
        return result;
    }

    public static void saveProperties(Context context, Map<String, Object> props) {
        if (props == null || props.isEmpty()) {
            MEMORY_FALLBACK.remove(KEY_PROPERTIES);
            SharedPreferences sp = prefs(context);
            if (sp != null) {
                try {
                    sp.edit().remove(KEY_PROPERTIES).apply();
                } catch (Throwable ignored) {
                }
            }
            return;
        }
        MEMORY_FALLBACK.put(KEY_PROPERTIES, new HashMap<String, Object>(props));
        try {
            JSONObject json = new JSONObject(props);
            putStringPref(context, KEY_PROPERTIES, json.toString());
        } catch (Throwable ignored) {
        }
    }

    public static String getMobileNumber(Context context) {
        return getStringPref(context, KEY_MOBILE_NUMBER, "");
    }

    public static void saveMobileNumber(Context context, String mobileNumber) {
        putStringPref(context, KEY_MOBILE_NUMBER, mobileNumber != null ? mobileNumber : "");
    }

    public static void setLatestNotificationNumber(Context context, int maxNum) {
        if (maxNum > 0) {
            putLongPref(context, KEY_LATEST_NOTIFICATION_NUM, maxNum);
        }
    }

    public static int getLatestNotificationNumber(Context context) {
        long val = getLongPref(context, KEY_LATEST_NOTIFICATION_NUM, 5L);
        return val > 0L ? (int) val : 5;
    }

    public static void setPushTime(Context context, Set<Integer> days, int startHour, int endHour) {
        if (days == null) {
            putBooleanPref(context, KEY_PUSH_TIME_CONFIGURED, false);
            putStringPref(context, KEY_PUSH_TIME_DAYS, "");
            return;
        }
        if (startHour < 0 || startHour > 23 || endHour < 0 || endHour > 23 || endHour < startHour) {
            return;
        }
        List<String> validDays = new ArrayList<String>();
        for (Integer day : days) {
            if (day != null && day >= 0 && day <= 6) {
                validDays.add(String.valueOf(day));
            }
        }
        putBooleanPref(context, KEY_PUSH_TIME_CONFIGURED, true);
        saveCsvSet(context, KEY_PUSH_TIME_DAYS, validDays);
        putLongPref(context, KEY_PUSH_TIME_START_HOUR, startHour);
        putLongPref(context, KEY_PUSH_TIME_END_HOUR, endHour);
    }

    public static boolean isPushTimeAllowed(Context context, int dayOfWeekZeroBasedSunday, int hourOfDay) {
        if (!getBooleanPref(context, KEY_PUSH_TIME_CONFIGURED, false)) {
            return true;
        }
        List<String> allowedDays = loadCsvList(context, KEY_PUSH_TIME_DAYS);
        if (!allowedDays.contains(String.valueOf(dayOfWeekZeroBasedSunday))) {
            return false;
        }
        int startHour = (int) getLongPref(context, KEY_PUSH_TIME_START_HOUR, 0L);
        int endHour = (int) getLongPref(context, KEY_PUSH_TIME_END_HOUR, 23L);
        return hourOfDay >= startHour && hourOfDay <= endHour;
    }

    public static void setSilenceTime(
        Context context,
        int startHour,
        int startMinute,
        int endHour,
        int endMinute
    ) {
        if (startHour == 0 && startMinute == 0 && endHour == 0 && endMinute == 0) {
            putBooleanPref(context, KEY_SILENCE_TIME_ENABLED, false);
            return;
        }
        if (startHour < 0 || startHour > 23 || startMinute < 0 || startMinute > 59
            || endHour < 0 || endHour > 23 || endMinute < 0 || endMinute > 59) {
            return;
        }
        putBooleanPref(context, KEY_SILENCE_TIME_ENABLED, true);
        putLongPref(context, KEY_SILENCE_START_HOUR, startHour);
        putLongPref(context, KEY_SILENCE_START_MIN, startMinute);
        putLongPref(context, KEY_SILENCE_END_HOUR, endHour);
        putLongPref(context, KEY_SILENCE_END_MIN, endMinute);
    }

    public static boolean isInSilenceTime(Context context, int hourOfDay, int minute) {
        if (!getBooleanPref(context, KEY_SILENCE_TIME_ENABLED, false)) {
            return false;
        }
        int startHour = (int) getLongPref(context, KEY_SILENCE_START_HOUR, 0L);
        int startMin = (int) getLongPref(context, KEY_SILENCE_START_MIN, 0L);
        int endHour = (int) getLongPref(context, KEY_SILENCE_END_HOUR, 0L);
        int endMin = (int) getLongPref(context, KEY_SILENCE_END_MIN, 0L);

        int currentTotal = hourOfDay * 60 + minute;
        int startTotal = startHour * 60 + startMin;
        int endTotal = endHour * 60 + endMin;
        if (startTotal == endTotal) {
            return false;
        }
        if (startTotal < endTotal) {
            return currentTotal >= startTotal && currentTotal <= endTotal;
        }
        return currentTotal >= startTotal || currentTotal <= endTotal;
    }
}
