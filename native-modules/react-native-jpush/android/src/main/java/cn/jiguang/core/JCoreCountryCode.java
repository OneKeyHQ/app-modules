package cn.jiguang.core;

import android.content.Context;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.os.Build;
import android.telephony.TelephonyManager;

import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/** Country hint for the Login frame. Only explicit overrides belong in preferences. */
final class JCoreCountryCode {
    private static final List<String> COUNTRIES = Arrays.asList(Locale.getISOCountries());

    private JCoreCountryCode() {}

    static String normalize(String value) {
        if (value == null) return "";
        String code = value.trim();
        if (code.length() != 2 || !code.matches("[A-Za-z]{2}")) return "";
        return COUNTRIES.contains(code.toUpperCase(Locale.ROOT)) ? code.toLowerCase(Locale.ROOT) : "";
    }

    static String forLogin(Context context, byte romPlatformMask) {
        long generation = JCoreStorage.getContentGeneration();
        if (!JCoreStorage.isCollectionAuth(context) || JCoreStorage.isPushStopped(context)) return "";

        String code = normalize(JCoreStorage.getCountryCode(context));
        if (code.isEmpty() && (romPlatformMask & 8) != 0 && context != null) {
            code = fromTelephony(context);
            if (code.isEmpty()) code = fromSystemLocale();
        }
        return generation == JCoreStorage.getContentGeneration() ? code : "";
    }

    private static String fromTelephony(Context context) {
        TelephonyManager phone;
        try {
            phone = (TelephonyManager) context.getSystemService(Context.TELEPHONY_SERVICE);
        } catch (RuntimeException unavailable) {
            return "";
        }
        if (phone == null) return "";
        try {
            String network = normalize(phone.getNetworkCountryIso());
            if (!network.isEmpty()) return network;
        } catch (RuntimeException unavailable) {
            // A SIM region may still be available without a registered network.
        }
        try {
            return normalize(phone.getSimCountryIso());
        } catch (RuntimeException unavailable) {
            return "";
        }
    }

    // The standalone SDK supports API 23 even though the React Native example targets 24+.
    @SuppressWarnings({"deprecation", "ObsoleteSdkInt"})
    private static String fromSystemLocale() {
        try {
            Configuration config = Resources.getSystem().getConfiguration();
            Locale locale = Build.VERSION.SDK_INT >= 24 ? config.getLocales().get(0) : config.locale;
            return locale == null ? "" : normalize(locale.getCountry());
        } catch (RuntimeException unavailable) {
            return "";
        }
    }
}
