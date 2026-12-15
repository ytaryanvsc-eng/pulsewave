package app.pulsewave;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.ContentResolver;
import android.content.IntentSender;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * Google sign-in through Google Play services, using the app's own Android OAuth client
 * (package app.pulsewave + the SHA-1 of the signing key). No client secret is involved.
 *
 * It asks for one permission: using the person's YouTube account (reading subscriptions and liking
 * videos). The access token is used here and never goes to the web page: the page only receives the
 * finished result, as a JSON string.
 *
 * One job runs at a time. A job is "load" (name, picture, channels), "rate" (like or un-like a video)
 * or "rating" (is this video already liked?).
 */
final class GoogleAuth {

    interface Listener {
        void onResult(String json);
    }

    static final int REQUEST_CODE = 4242;
    private static final String SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
    // uploading videos to the person's channel (added in version 2: people sign in again once to allow it)
    private static final String UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
    static final String API_BASE = "https://www.googleapis.com/youtube/v3";

    private final Activity activity;
    private final Listener listener;

    private volatile boolean busy;
    // the job that is running
    private volatile String kind = "load";
    private volatile boolean interactive;
    private volatile String videoId = "";
    private volatile String rating = "";
    // a job that arrived while another one was running
    private volatile String pendingKind;
    private volatile boolean pendingInteractive;
    private volatile String pendingVideo = "";
    private volatile String pendingRating = "";
    // the video chosen for an upload (set just before an upload job starts)
    private volatile Uri uploadUri;

    GoogleAuth(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;
    }

    /**
     * @param withScreen true when the person tapped "Sign in": Google may show its account picker and consent screen.
     *                   false for a quiet refresh: if Google would need a screen, nothing happens.
     */
    void start(boolean withScreen) {
        run("load", withScreen, "", "");
    }

    /** Like ("like") or un-like ("none") a video. Google may ask for permission the first time. */
    void rate(String id, String value) {
        run("rate", true, id, value);
    }

    /** Quietly find out whether a video is already liked. */
    void checkRating(String id) {
        run("rating", false, id, "");
    }

    /** The top comments on a video. Quiet: if Google needs a screen, the page is told to sign in again. */
    void comments(String id) {
        run("comments", false, id, "");
    }

    /** Post a comment as the person. Google may ask for permission first. */
    void comment(String id, String text) {
        run("comment", true, id, text);
    }

    /** Subscriber counts for channels. @param idsJson a JSON array of channel ids. */
    void counts(String idsJson) {
        run("counts", true, "", idsJson);
    }

    boolean isBusy() {
        return busy;
    }

    /**
     * Upload the video at uri to the person's channel. The metadata is the JSON the page built
     * (title, description, tags, privacy). Progress arrives as {"kind":"upload","phase":...} results.
     */
    void upload(Uri uri, String metaJson) {
        if (busy) {
            listener.onResult(uploadEvent("error", "BUSY", "Wait for the current Google request to finish, then try again.", 0, ""));
            return;
        }
        uploadUri = uri;
        listener.onResult(uploadEvent("picked", "", "", 0, ""));
        run("upload", true, "", metaJson == null ? "" : metaJson);
    }

    /** The person backed out of the file picker. */
    void uploadCancelled() {
        listener.onResult(uploadEvent("cancelled", "CANCELLED", "No video was chosen.", 0, ""));
    }

    private void run(String jobKind, boolean withScreen, String id, String value) {
        if (busy) {
            // keep the most important waiting job: one that may show a screen beats a quiet one
            if (pendingKind == null || withScreen || !pendingInteractive) {
                pendingKind = jobKind;
                pendingInteractive = withScreen;
                pendingVideo = id;
                pendingRating = value;
            }
            return;
        }
        busy = true;
        kind = jobKind;
        interactive = withScreen;
        videoId = id;
        rating = value;
        try {
            List<Scope> scopes = new ArrayList<>();
            scopes.add(new Scope(SCOPE));
            if ("upload".equals(jobKind)) scopes.add(new Scope(UPLOAD_SCOPE));
            AuthorizationRequest request = AuthorizationRequest.builder()
                    .setRequestedScopes(scopes)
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
        final String job = kind;
        final String id = videoId;
        final String value = rating;
        if ("upload".equals(job)) {
            new Thread(() -> doUpload(token, value), "pulsewave-upload").start();
            return;
        }
        new Thread(() -> {
            String json;
            try {
                YouTubeApi api = new YouTubeApi(API_BASE);
                JSONObject data;
                if ("comments".equals(job)) {
                    data = new JSONObject();
                    data.put("id", id);
                    data.put("items", api.comments(token, id));
                } else if ("comment".equals(job)) {
                    data = new JSONObject();
                    data.put("id", id);
                    data.put("posted", api.comment(token, id, value));
                } else if ("counts".equals(job)) {
                    data = new JSONObject();
                    data.put("items", api.counts(token, idList(value)));
                } else if ("rate".equals(job)) {
                    api.rate(token, id, value);
                    data = new JSONObject();
                    data.put("id", id);
                    data.put("rating", value);
                } else if ("rating".equals(job)) {
                    data = new JSONObject();
                    data.put("id", id);
                    data.put("rating", api.getRating(token, id));
                } else {
                    data = api.load(token);
                }
                data.put("ok", true);
                data.put("kind", job);
                data.put("interactive", interactive);
                json = data.toString();
            } catch (YouTubeApi.ApiError e) {
                json = error(e.code, e.getMessage());
            } catch (Exception e) {
                json = error("FAILED", "Something went wrong while talking to YouTube.");
            }
            finish(json);
        }, "pulsewave-google").start();
    }

    private void doUpload(String token, String metaJson) {
        Uri uri = uploadUri;
        try {
            ContentResolver cr = activity.getContentResolver();
            String mime = cr.getType(uri);
            if (mime == null || !mime.startsWith("video/")) mime = "video/mp4";
            long length = -1;
            try (AssetFileDescriptor afd = cr.openAssetFileDescriptor(uri, "r")) {
                if (afd != null) length = afd.getLength();
            } catch (Exception ignored) {
                // some pickers only report the size through the query below
            }
            if (length <= 0) {
                try (Cursor cur = cr.query(uri, new String[] {OpenableColumns.SIZE}, null, null, null)) {
                    if (cur != null && cur.moveToFirst() && !cur.isNull(0)) length = cur.getLong(0);
                }
            }
            if (length <= 0) {
                throw new YouTubeApi.ApiError("FAILED", "Pulsewave could not read the size of that video. Pick it from your phone's storage.");
            }
            JSONObject meta = YouTubeApi.uploadBody(metaJson);
            try (InputStream in = cr.openInputStream(uri)) {
                if (in == null) throw new YouTubeApi.ApiError("FAILED", "Pulsewave could not open that video.");
                final long total = length;
                String id = new YouTubeApi(API_BASE).upload(token, meta, mime, in, length, (sent, all) -> {
                    int pct = (int) (sent * 100 / total);
                    listener.onResult(uploadEvent("progress", "", "", pct, ""));
                });
                finish(uploadEvent("done", "", "", 100, id));
            }
        } catch (YouTubeApi.ApiError e) {
            finish(uploadEvent("error", e.code, e.getMessage(), 0, ""));
        } catch (Exception e) {
            finish(uploadEvent("error", "FAILED", "The upload did not finish. Try again.", 0, ""));
        }
    }

    private static String uploadEvent(String phase, String code, String message, int pct, String id) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", phase.equals("done") || phase.equals("picked") || phase.equals("progress"));
            o.put("kind", "upload");
            o.put("phase", phase);
            o.put("pct", pct);
            o.put("id", id);
            if (!code.isEmpty()) o.put("code", code);
            if (!message.isEmpty()) o.put("message", message);
            return o.toString();
        } catch (JSONException e) {
            return "{\"ok\":false,\"kind\":\"upload\",\"phase\":\"error\",\"code\":\"FAILED\"}";
        }
    }

    /** The channel ids in a JSON array string (ignores anything that is not a channel id). */
    private static List<String> idList(String json) {
        List<String> ids = new ArrayList<>();
        try {
            JSONArray arr = new JSONArray(json == null ? "[]" : json);
            for (int i = 0; i < arr.length() && ids.size() < 200; i++) {
                String id = arr.optString(i, "");
                if (id.matches("^UC[\\w-]{22}$")) ids.add(id);
            }
        } catch (JSONException ignored) {
            // no ids
        }
        return ids;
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
            o.put("kind", kind);
            o.put("id", videoId);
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
        final String next = pendingKind;
        if (next != null) {
            final boolean screen = pendingInteractive;
            final String id = pendingVideo;
            final String value = pendingRating;
            pendingKind = null;
            pendingInteractive = false;
            pendingVideo = "";
            pendingRating = "";
            activity.runOnUiThread(() -> run(next, screen, id, value));
        }
    }
}
