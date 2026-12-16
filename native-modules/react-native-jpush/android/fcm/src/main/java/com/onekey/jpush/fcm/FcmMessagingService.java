package com.onekey.jpush.fcm;

import android.content.Intent;
import android.os.Bundle;
import android.text.TextUtils;
import cn.jiguang.api.JCoreManager;
import cn.jiguang.core.JCoreStorage;
import cn.jiguang.plugins.push.common.JLogger;
import cn.jpush.android.api.JPushInterface;
import cn.jpush.android.api.JThirdPlatFormInterface;
import cn.jpush.android.local.ActionHelper;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

public final class FcmMessagingService extends FirebaseMessagingService {
    @Override
    public void handleIntent(Intent intent) {
        // Firebase may display background notifications before onMessageReceived is called.
        if (JCoreStorage.isPushStopped(this) || !JCoreStorage.isCollectionAuth(this)) {
            JLogger.i("FCM receive blocked by push or authorization state");
            return;
        }
        super.handleIntent(withNotificationTap(intent));
    }

    private Intent withNotificationTap(Intent intent) {
        Bundle extras = intent.getExtras();
        if (extras == null || !"com.google.android.c2dm.intent.RECEIVE".equals(intent.getAction())) {
            return intent;
        }
        try {
            RemoteMessage remote = new RemoteMessage(extras);
            RemoteMessage.Notification notification = remote.getNotification();
            if (notification == null || remote.getData().isEmpty()) {
                return intent;
            }
            String action = notification.getClickAction();
            boolean defaultTap = TextUtils.isEmpty(action) && notification.getLink() == null;
            if (!defaultTap && !JPushInterface.ACTION_NOTIFICATION_OPENED.equals(action)) {
                return intent;
            }

            // Firebase builds the background PendingIntent without calling onMessageReceived.
            String raw = normalizedMessage(remote);
            if (raw == null || TextUtils.isEmpty(JThirdPlatFormInterface.parseMessage(this, raw).msgId)) {
                return intent;
            }
            Intent routed = new Intent(intent)
                .putExtra("gcm.n.click_action", JPushInterface.ACTION_NOTIFICATION_OPENED)
                .putExtra("JMessageExtra", raw);
            if (defaultTap) {
                // Keep Firebase's original custom strings separate from the normalized opened event.
                Bundle data = new Bundle();
                for (Map.Entry<String, String> entry : remote.getData().entrySet()) {
                    data.putString(entry.getKey(), entry.getValue());
                }
                routed.putExtra(ActionHelper.EXTRA_FCM_LAUNCH_DATA, data);
            }
            return routed;
        } catch (Exception invalidMessage) {
            JLogger.w("FCM tap metadata rejected");
            return intent;
        }
    }

    @Override
    public void onNewToken(String token) {
        if (JCoreStorage.isPushStopped(this) || !JCoreStorage.isCollectionAuth(this)) {
            return;
        }
        // Initialize the transport without fetching and submitting this token a second time.
        JCoreManager.init(getApplicationContext());
        FcmPushManager.acceptToken(getApplicationContext(), token);
    }

    @Override
    public void onMessageReceived(RemoteMessage remoteMessage) {
        if (JCoreStorage.isPushStopped(this) || !JCoreStorage.isCollectionAuth(this)) {
            return;
        }
        try {
            String raw = normalizedMessage(remoteMessage);
            if (raw == null) {
                return;
            }
            Bundle payload = new Bundle();
            payload.putString("JMessageExtra", raw);
            payload.putByte("platform", (byte) 8);
            ActionHelper.getInstance().doAction(
                getApplicationContext(),
                JThirdPlatFormInterface.ACTION_PLUGIN_PALTFORM_ON_MESSAGING,
                payload
            );
        } catch (Exception invalidMessage) {
            JLogger.w("FCM payload rejected");
        }
    }

    private static String normalizedMessage(RemoteMessage remoteMessage) throws JSONException {
        Map<String, String> data = remoteMessage.getData();
        String raw = data.get("JMessageExtra");
        JSONObject message;
        if (raw == null || raw.isEmpty()) {
            message = new JSONObject(data);
            String importance = data.get("n_importance");
            if (importance != null) {
                try {
                    message.put("n_importance", new JSONObject(importance));
                } catch (JSONException invalidImportance) {
                    // Ignore malformed channel metadata and deliver the rest of the message.
                }
            }
        } else {
            String decoded = JThirdPlatFormInterface.decodeMessageJson(raw);
            if (decoded == null) {
                JLogger.w("FCM payload rejected");
                return null;
            }
            message = new JSONObject(decoded);
        }
        RemoteMessage.Notification notification = remoteMessage.getNotification();
        if (notification != null) {
            if (!message.has("n_title") && !message.has("title")) {
                message.put("n_title", notification.getTitle());
            }
            if (!message.has("n_content") && !message.has("alert") && !message.has("content")) {
                message.put("n_content", notification.getBody());
            }
        }
        if (!message.has("msg_id") && !message.has("_jmsgid_") && !message.has("_j_msgid")) {
            message.put("msg_id", remoteMessage.getMessageId());
        }
        if (!message.has("n_extras") && !message.has("extras") && !data.containsKey("JMessageExtra")) {
            message.put("n_extras", new JSONObject(data));
        }
        return message.toString();
    }
}
