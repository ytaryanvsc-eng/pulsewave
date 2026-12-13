package app.pulsewave;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.IntentSender;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Collections;

/**
 * Google sign-in through Google Play services, using the app's own Android OAuth client
 * (package app.pulsewave + the SHA-1 of the signing key). No client secret is involved.
 *
 * It asks for one read-only permission: seeing the person's YouTube account. The access token is used
 * here to read the name, picture and subscriptions (see YouTubeApi) and never goes to the web page.
 * The finished result is handed to the listener as a JSON string.
 */
final class GoogleAuth {

    interface Listener {
        void onResult(String json);
    }

    static final int REQUEST_CODE = 4242;
    private static final String SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
    static final String API_BASE = "https://www.googleapis.com/youtube/v3";

    private final Activity activity;
    private final Listener listener;
    private volatile boolean busy;
    private volatile boolean interactive;
    private volatile boolean pendingScreen;

    GoogleAuth(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;
    }

    /**
     * @param withScreen true when the person tapped "Sign in": Google may show its account picker and consent screen.
     *                   false for a quiet refresh: if Google would need a screen, nothing happens.
     */
    void start(boolean withScreen) {
        if (busy) {
            // a quiet refresh is still running and the person just tapped "Sign in": do it right after
            if (withScreen) pendingScreen = true;
            return;
        }
        busy = true;
        interactive = withScreen;
        try {
            AuthorizationRequest request = AuthorizationRequest.builder()
                    .setRequestedScopes(Collections.singletonList(new Scope(SCOPE)))
                    .build();
            Identity.getAuthorizationClient(activity)
                    .authorize(request)
                    .addOnSuccessListener(result -> onAuthorized(result))
                    .addOnFailureListener(e -> fail(e));
        } catch (Exception e) {
            fail(e);
        }
    }

    private void onAuthorized(AuthorizationResult result) {
        if (result.hasResolution()) {
            if (!interactive) {
                finish(error("NEEDS_UI", "Sign in again to refresh your channels."));
                return;
            }
            PendingIntent pending = result.getPendingIntent();
            if (pending == null) {
                finish(error("FAILED", "Google could not open its sign-in screen."));
                return;
            }
            try {
                activity.startIntentSenderForResult(pending.getIntentSender(), REQUEST_CODE, null, 0, 0, 0);
            } catch (IntentSender.SendIntentException e) {
                finish(error("FAILED", "Google could not open its sign-in screen."));
            }
            return;
        }
        useToken(result.getAccessToken());
    }

    /** Called from Activity.onActivityResult. Returns true when the result was ours. */
    boolean onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQUEST_CODE) return false;
        if (resultCode != Activity.RESULT_OK || data == null) {
            finish(error("CANCELLED", "Sign-in was cancelled."));
            return true;
        }
        try {
            AuthorizationResult result = Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(data);
            useToken(result.getAccessToken());
        } catch (ApiException e) {
            fail(e);
        }
        return true;
    }

    private void useToken(final String token) {
        if (token == null || token.isEmpty()) {
            finish(error("FAILED", "Google did not give Pulsewave access."));
            return;
        }
        new Thread(() -> {
            String json;
            try {
                JSONObject data = new YouTubeApi(API_BASE).load(token);
                data.put("ok", true);
                data.put("interactive", interactive);
                json = data.toString();
            } catch (YouTubeApi.ApiError e) {
                json = error(e.code, e.getMessage());
            } catch (Exception e) {
                json = error("FAILED", "Something went wrong while reading your channels.");
            }
            finish(json);
        }, "pulsewave-google").start();
    }

    private void fail(Exception e) {
        int code = e instanceof ApiException ? ((ApiException) e).getStatusCode() : -1;
        switch (code) {
            case 12501: // sign-in cancelled
            case 16:    // cancelled
                finish(error("CANCELLED", "Sign-in was cancelled."));
                break;
            case 10:    // DEVELOPER_ERROR: the app's package or signing key does not match the Android client
                finish(error("SETUP", "Google does not recognise this app. On your Android client the package must be "
                        + "app.pulsewave and the SHA-1 must match this app's key."));
                break;
            case 12500: // sign-in failed
                finish(error("SETUP", "Google could not finish the sign-in. Check that your account is a test user "
                        + "on the consent screen and that YouTube Data API v3 is turned on."));
                break;
            case 7:     // network error
            case 8:     // internal error, usually a dropped connection
                finish(error("NETWORK", "Could not reach Google. Check your connection."));
                break;
            case 1:     // service missing
            case 2:     // update required
            case 3:     // service disabled
                finish(error("UNAVAILABLE", "Google Play services is missing or needs an update on this phone."));
                break;
            default:
                finish(error("FAILED", "Google sign-in failed" + (code >= 0 ? " (code " + code + ")." : ".")));
        }
    }

    private String error(String code, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("interactive", interactive);
            o.put("code", code);
            o.put("message", message);
            return o.toString();
        } catch (JSONException e) {
            return "{\"ok\":false,\"code\":\"FAILED\"}";
        }
    }

    private void finish(String json) {
        busy = false;
        listener.onResult(json);
        if (pendingScreen) {
            pendingScreen = false;
            activity.runOnUiThread(() -> start(true));
        }
    }
}
