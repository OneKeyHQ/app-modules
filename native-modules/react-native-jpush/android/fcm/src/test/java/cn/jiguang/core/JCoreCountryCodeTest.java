package cn.jiguang.core;

import static org.junit.Assert.assertEquals;
import static org.mockito.Mockito.*;

import android.content.Context;
import android.content.ContextWrapper;
import android.telephony.TelephonyManager;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, manifest = Config.NONE, qualifiers = "fr-rCA")
public class JCoreCountryCodeTest {
    private static final byte FCM = 8;
    private Context context;
    private TelephonyManager phone;

    @Before public void setUp() {
        context = new ContextWrapper(RuntimeEnvironment.getApplication()) {
            @Override public Object getSystemService(String name) {
                return Context.TELEPHONY_SERVICE.equals(name) ? phone : super.getSystemService(name);
            }
        };
        phone = mock(TelephonyManager.class);
        reset();
    }

    @After public void reset() {
        JCoreStorage.setCollectionAuth(context, true);
        JCoreStorage.setPushStopped(context, false);
        JCoreStorage.setCountryCode(context, "");
    }

    @Test public void explicitOverrideCanBeClearedAndAutomaticValuesAreNotPersisted() {
        JCoreStorage.setCountryCode(context, " IN ");
        JCoreStorage.setCountryCode(context, "ZZ");
        assertEquals("in", JCoreCountryCode.forLogin(context, FCM));
        verifyNoInteractions(phone);
        JCoreStorage.setCountryCode(context, "");
        when(phone.getNetworkCountryIso()).thenReturn("sG");
        assertEquals("sg", JCoreCountryCode.forLogin(context, (byte) 0x28));
        assertEquals("", JCoreStorage.getCountryCode(context));
        JCoreStorage.putSpValue(context, "country_code", "not-a-country");
        assertEquals("sg", JCoreCountryCode.forLogin(context, FCM));
        assertEquals("", JCoreCountryCode.normalize(null));
        assertEquals("", JCoreCountryCode.normalize("éé"));
    }

    @Test public void simThenSystemRegionFallbackSurvivesUnavailableTelephony() {
        when(phone.getNetworkCountryIso()).thenThrow(new SecurityException());
        when(phone.getSimCountryIso()).thenReturn("CN").thenThrow(new UnsupportedOperationException());
        assertEquals("cn", JCoreCountryCode.forLogin(context, FCM));
        assertEquals("ca", JCoreCountryCode.forLogin(context, FCM));
        phone = null;
        assertEquals("ca", JCoreCountryCode.forLogin(context, FCM));
    }

    @Test public void automaticLookupRequiresFcmAndAnEnabledAuthorizedSession() {
        assertEquals("", JCoreCountryCode.forLogin(context, (byte) 0));
        JCoreStorage.setCollectionAuth(context, false);
        assertEquals("", JCoreCountryCode.forLogin(context, FCM));
        JCoreStorage.setCollectionAuth(context, true);
        JCoreStorage.setPushStopped(context, true);
        assertEquals("", JCoreCountryCode.forLogin(context, FCM));
        verifyNoInteractions(phone);
    }

    @Test public void revokedAuthorizationDiscardsAnInFlightLookup() {
        when(phone.getNetworkCountryIso()).thenAnswer(invocation -> {
            JCoreStorage.setCollectionAuth(context, false);
            return "JP";
        });
        assertEquals("", JCoreCountryCode.forLogin(context, FCM));
    }
}
