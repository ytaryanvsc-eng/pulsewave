package app.pulsewave;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * Pulsewave for Android: a thin shell around the Pulsewave web app.
 *
 * - Opens the server address saved in the app (default: BuildConfig.DEFAULT_SERVER_URL).
 * - If the server can't be reached, shows assets/connect.html where the address can be changed.
 * - Files the web app finishes are saved to the phone's Downloads folder with the system download manager.
 * - Links that leave the server (for example to YouTube) open in the browser.
 * - Videos play inside the page (YouTube's embedded player); its full-screen button turns the phone sideways.
 */
public class MainActivity extends Activity {

    private static final String PREFS = "pulsewave";
    private static final String KEY_SERVER = "server_url";
    private static final String ASSET_PREFIX = "file:///android_asset/";
    private static final String CONNECT_PAGE = ASSET_PREFIX + "connect.html";
    private static final int REQ_STORAGE = 1;

    private FrameLayout root;
    private WebView web;
    private String[] pendingDownload; // url, contentDisposition, mimeType
    private GoogleAuth google;
    private ValueCallback<Uri[]> fileCallback; // the photo picker for stories
    private static final int FILE_REQUEST = 4243;
    private static final int UPLOAD_PICK = 4244;
    private volatile String pendingUploadMeta = "";

    // full-screen video
    private View customView;
    private WebChromeClient.CustomViewCallback customCallback;
    private int savedUi;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        web.setBackgroundColor(0xFFF4F5F8);
        root = new FrameLayout(this);
        root.setBackgroundColor(0xFFF4F5F8);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // keeps search history and the downloads list
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUserAgentString(settings.getUserAgentString() + " PulsewaveApp");

        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true); // the embedded player needs them

        google = new GoogleAuth(this, this::pushGoogle);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) ->
                startDownload(url, contentDisposition, mimeType));

        loadServer();
    }

    // ---------- server address ----------

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private String serverUrl() {
        return prefs().getString(KEY_SERVER, BuildConfig.DEFAULT_SERVER_URL);
    }

    private void loadServer() {
        web.loadUrl(serverUrl());
    }

    private void showConnect(String reason) {
        String url = CONNECT_PAGE + "?server=" + Uri.encode(serverUrl());
        if (reason != null && !reason.isEmpty()) {
            url += "&reason=" + Uri.encode(reason);
        }
        web.loadUrl(url);
    }

    private boolean onConnectPage() {
        String current = web.getUrl();
        return current != null && current.startsWith(ASSET_PREFIX);
    }

    /** Turns what a person typed into a full address, or returns null if it can't be one. */
    static String normalize(String raw) {
        if (raw == null) return null;
        String v = raw.trim();
        if (v.isEmpty()) return null;
        if (!v.matches("(?i)^https?://.*")) {
            boolean local = v.matches("(?i)^(localhost|127\\.\\d+\\.\\d+\\.\\d+|10\\.\\d+\\.\\d+\\.\\d+"
                    + "|192\\.168\\.\\d+\\.\\d+|172\\.(1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+)(:\\d+)?(/.*)?$");
            v = (local ? "http://" : "https://") + v;
        }
        while (v.endsWith("/")) {
            v = v.substring(0, v.length() - 1);
        }
        Uri uri = Uri.parse(v);
        String host = uri.getHost();
        return (host == null || host.isEmpty()) ? null : v;
    }

    private static boolean sameOrigin(Uri a, Uri b) {
        return a.getScheme() != null && a.getScheme().equals(b.getScheme())
                && a.getHost() != null && a.getHost().equalsIgnoreCase(b.getHost())
                && a.getPort() == b.getPort();
    }

    // ---------- web view callbacks ----------

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return false;
            Uri uri = request.getUrl();
            if (uri.toString().startsWith(ASSET_PREFIX)) return false;
            if (sameOrigin(uri, Uri.parse(serverUrl()))) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (Exception ignored) {
                // no app can open it
            }
            return true;
        }

        // On Android 6+ this is only called when the main page fails to load.
        @SuppressWarnings("deprecation")
        @Override
        public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
            showConnect(description);
        }
    }

    /** Lets the video player go full screen. */
    private class Chrome extends WebChromeClient {
        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) {
                callback.onCustomViewHidden();
                return;
            }
            customView = view;
            customCallback = callback;
            view.setBackgroundColor(0xFF000000);
            root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            enterFullscreen();
        }

        @Override
        public void onHideCustomView() {
            hideCustomView();
        }

        // "Choose a photo" buttons in the web app (stories) open the phone's own picker.
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            try {
                startActivityForResult(params.createIntent(), FILE_REQUEST);
            } catch (Exception e) {
                fileCallback = null;
                callback.onReceiveValue(null);
                return false;
            }
            return true;
        }

        // The default poster can crash on some phones; a 1x1 picture avoids it.
        @Override
        public Bitmap getDefaultVideoPoster() {
            return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
        }
    }

    private void hideCustomView() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        exitFullscreen();
        WebChromeClient.CustomViewCallback cb = customCallback;
        customCallback = null;
        if (cb != null) cb.onCustomViewHidden();
    }

    @SuppressWarnings("deprecation")
    private void enterFullscreen() {
        View decor = getWindow().getDecorView();
        savedUi = decor.getSystemUiVisibility();
        decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
    }

    @SuppressWarnings("deprecation")
    private void exitFullscreen() {
        getWindow().getDecorView().setSystemUiVisibility(savedUi);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    }

    /** True while the page on screen comes from the server the app is set to (not the connect page). */
    private boolean onServerPage() {
        String current = web.getUrl();
        if (current == null || onConnectPage()) return false;
        try {
            return sameOrigin(Uri.parse(current), Uri.parse(serverUrl()));
        } catch (Exception e) {
            return false;
        }
    }

    /** Hands the finished Google result (name, picture, channels; never the access token) to the page. */
    private void pushGoogle(final String json) {
        runOnUiThread(() -> {
            if (web == null || !onServerPage()) return;
            web.evaluateJavascript("window.__pwGoogle&&window.__pwGoogle(" + JSONObject.quote(json) + ")", null);
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_REQUEST) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
                fileCallback = null;
            }
            return;
        }
        if (requestCode == UPLOAD_PICK) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                google.upload(data.getData(), pendingUploadMeta);
            } else {
                google.uploadCancelled();
            }
            return;
        }
        if (google != null && google.onActivityResult(requestCode, resultCode, data)) return;
        super.onActivityResult(requestCode, resultCode, data);
    }

    /** Methods the web app can call. Only the app's own connect page may change the server. */
    public class Bridge {
        /** "Sign in with Google": Google's own account and consent screens open on top of the app. */
        @JavascriptInterface
        public void googleSignIn() {
            runOnUiThread(() -> {
                if (onServerPage()) google.start(true);
            });
        }

        /** Like ("like") or un-like ("none") a video on the person's YouTube account. */
        @JavascriptInterface
        public void googleRate(final String id, final String value) {
            runOnUiThread(() -> {
                if (onServerPage()) google.rate(id == null ? "" : id, value == null ? "" : value);
            });
        }

        /** Quietly checks whether a video is already liked. */
        @JavascriptInterface
        public void googleRating(final String id) {
            runOnUiThread(() -> {
                if (onServerPage()) google.checkRating(id == null ? "" : id);
            });
        }

        /** Quiet refresh of the name and channels. Never shows a screen. */
        @JavascriptInterface
        public void googleRefresh() {
            runOnUiThread(() -> {
                if (onServerPage()) google.start(false);
            });
        }

        /** The top comments on a video (read-only, quiet). */
        @JavascriptInterface
        public void googleComments(final String id) {
            runOnUiThread(() -> {
                if (onServerPage()) google.comments(id == null ? "" : id);
            });
        }

        /** Post a comment on a video as the signed-in person. */
        @JavascriptInterface
        public void googleComment(final String id, final String text) {
            runOnUiThread(() -> {
                if (onServerPage()) google.comment(id == null ? "" : id, text == null ? "" : text);
            });
        }

        /** Subscriber counts for a JSON array of channel ids. */
        @JavascriptInterface
        public void googleCounts(final String idsJson) {
            runOnUiThread(() -> {
                if (onServerPage()) google.counts(idsJson == null ? "[]" : idsJson);
            });
        }

        /** Choose a video from this phone and upload it to the person's channel. meta is the JSON from the Create screen. */
        @JavascriptInterface
        public void googleUpload(final String meta) {
            runOnUiThread(() -> {
                if (!onServerPage()) return;
                if (google.isBusy()) {
                    google.upload(null, "");
                    return;
                }
                pendingUploadMeta = meta == null ? "" : meta;
                Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("video/*");
                startActivityForResult(pick, UPLOAD_PICK);
            });
        }

        @JavascriptInterface
        public void openSettings() {
            runOnUiThread(() -> showConnect(null));
        }

        @JavascriptInterface
        public void setServer(final String raw) {
            runOnUiThread(() -> {
                if (!onConnectPage()) return;
                String url = normalize(raw);
                if (url == null) {
                    Toast.makeText(MainActivity.this, "Enter a valid server address.", Toast.LENGTH_SHORT).show();
                    return;
                }
                prefs().edit().putString(KEY_SERVER, url).apply();
                loadServer();
            });
        }
    }

    // ---------- saving files ----------

    private void startDownload(String url, String contentDisposition, String mimeType) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            pendingDownload = new String[]{url, contentDisposition, mimeType};
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
            return;
        }
        enqueue(url, contentDisposition, mimeType);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_STORAGE || pendingDownload == null) return;
        String[] pending = pendingDownload;
        pendingDownload = null;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            enqueue(pending[0], pending[1], pending[2]);
        } else {
            Toast.makeText(this, "Allow storage access to save files to Downloads.", Toast.LENGTH_LONG).show();
        }
    }

    private void enqueue(String url, String contentDisposition, String mimeType) {
        try {
            String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            if (mimeType != null && !mimeType.isEmpty()) request.setMimeType(mimeType);
            request.setTitle(name);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            manager.enqueue(request);
            Toast.makeText(this, "Saving " + name + " to Downloads", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Toast.makeText(this, "Couldn't save the file: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    // ---------- back button ----------

    @Override
    public void onBackPressed() {
        if (customView != null) {
            hideCustomView();
            return;
        }
        if (onConnectPage()) {
            finish();
            return;
        }
        // Let the web app close its sheet / leave a tab first; it answers true when it handled the press.
        web.evaluateJavascript("(function(){return !!(window.__pwBack && window.__pwBack());})()", value -> {
            if ("true".equals(value)) return;
            if (web.canGoBack()) web.goBack();
            else finish();
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush(); // keeps the Friends sign-in if the app is closed
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        hideCustomView();
        web.destroy();
        super.onDestroy();
    }
}
