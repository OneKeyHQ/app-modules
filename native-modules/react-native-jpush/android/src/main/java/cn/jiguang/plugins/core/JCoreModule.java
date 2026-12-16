
package cn.jiguang.plugins.core;

import android.app.Activity;
import android.app.Application;
import android.os.Bundle;
import android.util.Log;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Callback;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableArray;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.bridge.WritableMap;

import org.json.JSONObject;

import java.util.Collections;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import cn.jiguang.api.utils.JCollectionAuth;
import cn.jiguang.api.JCoreInterface;
import cn.jiguang.plugins.push.JPushModule;

public class JCoreModule extends ReactContextBaseJavaModule {

    public static volatile ReactApplicationContext reactContext;
    private boolean invalidated;


    public JCoreModule(ReactApplicationContext reactApplicationContext) {
        super(reactApplicationContext);
        reactContext = reactApplicationContext;
        JPushModule.retainReactContext(reactApplicationContext);
    }

    @Override
    public void invalidate() {
        synchronized (this) {
            if (invalidated) return;
            invalidated = true;
        }
        JPushModule.releaseReactContext(getReactApplicationContext());
        super.invalidate();
    }

    @Override
    public String getName() {
        return "JCoreModule";
    }

    @Override
    public Map<String, Object> getConstants() {
        return Collections.singletonMap("supportsCountryCodeReset", true);
    }

    @ReactMethod
    public void setAuth(boolean bool){
        JCollectionAuth.setAuth(reactContext,bool);
    }
    @ReactMethod
    public void enableAutoWakeup(boolean bool) {
        JCollectionAuth.enableAutoWakeup(reactContext,bool);
    }
    @ReactMethod
    public void setCountryCode(ReadableMap readableMap){
        if (readableMap == null) {
            return;
        }
        String code = readableMap.getString("code");
        if (code != null) JCoreInterface.setCountryCode(reactContext, code);
    }

    @ReactMethod
    public void enableSDKLocalLog(ReadableMap readableMap){
        if (readableMap == null) {
            return;
        }
        boolean enable = false;
        if (readableMap.hasKey("enable")) {
            enable = readableMap.getBoolean("enable");
        }
        boolean uploadJgToServer = false;
       if (readableMap.hasKey("uploadJgToServer")) {
            uploadJgToServer = readableMap.getBoolean("uploadJgToServer");
        }
        JCoreInterface.enableSDKLocalLog(reactContext,enable,uploadJgToServer);
    }

    @ReactMethod
    public void readNewLogs(Callback callback) {
        if (callback == null) {
            return;
        }
        String logs = JCoreInterface.readNewLogs(reactContext);
        WritableMap writableMap = Arguments.createMap();
        writableMap.putString("logs", logs);
        callback.invoke(writableMap);
    }


}
