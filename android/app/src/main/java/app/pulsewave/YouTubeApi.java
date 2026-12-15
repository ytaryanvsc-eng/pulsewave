package app.pulsewave;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Reads the signed-in person's name, picture and subscriptions from the YouTube Data API (read-only).
 * The access token stays in this class: the web page only ever receives the finished result.
 * Blocking network calls, so run it on a background thread.
 */
final class YouTubeApi {

    /** A problem that can be explained to the person. */
    static final class ApiError extends Exception {
        final String code;

        ApiError(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    private static final Pattern CHANNEL_ID = Pattern.compile("^UC[\\w-]{22}$");
    // pictures are only taken from Google's own image hosts
    private static final Pattern IMAGE_URL = Pattern.compile("^https://(yt3\\.ggpht\\.com|yt3\\.googleusercontent\\.com|lh3\\.googleusercontent\\.com)/[^\\s\"'<>]{1,400}$");
    private static final Pattern VIDEO_ID = Pattern.compile("^[\\w-]{11}$");
    private static final int PAGES = 3;
    private static final int PAGE_SIZE = 50;

    private final String base;

    /** @param base normally https://www.googleapis.com/youtube/v3 (tests point it at a stand-in server) */
    YouTubeApi(String base) {
        String b = base;
        while (b.endsWith("/")) b = b.substring(0, b.length() - 1);
        this.base = b;
    }

    /** Returns {"profile": {"name", "avatar"}, "subs": [{"id", "name", "avatar"}, ...]}. */
    JSONObject load(String token) throws ApiError {
        JSONObject out = new JSONObject();
        try {
            JSONObject profile = new JSONObject();
            profile.put("name", "Google account");
            profile.put("avatar", "");
            JSONObject mine = get("/channels?part=snippet&mine=true", token, false);
            JSONArray mineItems = mine == null ? null : mine.optJSONArray("items");
            if (mineItems != null && mineItems.length() > 0) {
                JSONObject snippet = mineItems.getJSONObject(0).optJSONObject("snippet");
                if (snippet != null) {
                    String title = clean(snippet.optString("title", ""));
                    if (!title.isEmpty()) profile.put("name", title);
                    profile.put("avatar", picture(snippet));
                }
            }

            JSONArray subs = new JSONArray();
            Set<String> seen = new HashSet<>();
            String pageToken = "";
            for (int page = 0; page < PAGES; page++) {
                String path = "/subscriptions?part=snippet&mine=true&order=relevance&maxResults=" + PAGE_SIZE
                        + (pageToken.isEmpty() ? "" : "&pageToken=" + enc(pageToken));
                JSONObject j;
                try {
                    // a person without a YouTube channel gets a 404 here: that simply means no subscriptions
                    j = get(path, token, true);
                } catch (ApiError e) {
                    if (page == 0) throw e; // later pages failing: keep what we already have
                    break;
                }
                if (j == null) break;
                JSONArray items = j.optJSONArray("items");
                if (items != null) {
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject snippet = items.getJSONObject(i).optJSONObject("snippet");
                        if (snippet == null) continue;
                        JSONObject res = snippet.optJSONObject("resourceId");
                        String id = res == null ? "" : res.optString("channelId", "");
                        if (!CHANNEL_ID.matcher(id).matches() || !seen.add(id)) continue;
                        JSONObject one = new JSONObject();
                        one.put("id", id);
                        one.put("name", clean(snippet.optString("title", "")));
                        one.put("avatar", picture(snippet));
                        subs.put(one);
                    }
                }
                pageToken = j.optString("nextPageToken", "");
                if (pageToken.isEmpty()) break;
            }
            out.put("profile", profile);
            out.put("subs", subs);
            return out;
        } catch (JSONException e) {
            throw new ApiError("FAILED", "Google sent something Pulsewave could not read.");
        }
    }

    private static String clean(String s) {
        String t = s == null ? "" : s.replaceAll("[\\p{Cntrl}]", " ").trim();
        return t.length() > 100 ? t.substring(0, 100) : t;
    }

    private static String picture(JSONObject snippet) {
        JSONObject thumbs = snippet.optJSONObject("thumbnails");
        if (thumbs == null) return "";
        JSONObject t = thumbs.optJSONObject("default");
        if (t == null) t = thumbs.optJSONObject("medium");
        String url = t == null ? "" : t.optString("url", "");
        return IMAGE_URL.matcher(url).matches() ? url : "";
    }

    private static String enc(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    /** One GET with the bearer token. When emptyOn404 is set, a 404 gives null instead of an error. */
    private JSONObject get(String path, String token, boolean emptyOn404) throws ApiError {
        return request("GET", path, token, emptyOn404);
    }

    /** Likes (rating "like") or un-likes (rating "none") a video on the person's YouTube account. */
    void rate(String token, String videoId, String rating) throws ApiError {
        if (!VIDEO_ID.matcher(videoId).matches() || !("like".equals(rating) || "none".equals(rating))) {
            throw new ApiError("FAILED", "That video cannot be rated.");
        }
        request("POST", "/videos/rate?id=" + videoId + "&rating=" + rating, token, false);
    }

    /** "like" or "none" for one video. A person without a YouTube channel just gets "none". */
    String getRating(String token, String videoId) throws ApiError {
        if (!VIDEO_ID.matcher(videoId).matches()) return "none";
        JSONObject j = request("GET", "/videos/getRating?id=" + videoId, token, true);
        JSONArray items = j == null ? null : j.optJSONArray("items");
        try {
            if (items != null && items.length() > 0) {
                return "like".equals(items.getJSONObject(0).optString("rating", "none")) ? "like" : "none";
            }
        } catch (JSONException ignored) {
            // fall through
        }
        return "none";
    }

    /** One call with the bearer token. When emptyOn404 is set, a 404 gives null instead of an error. */
    private JSONObject request(String method, String path, String token, boolean emptyOn404) throws ApiError {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base + path).openConnection();
            c.setRequestMethod(method);
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("Accept", "application/json");
            if ("POST".equals(method)) {
                // Google wants an explicit empty body (Content-Length: 0) on these calls
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(0);
                c.getOutputStream().close();
            }
            int status = c.getResponseCode();
            String text = read(status >= 400 ? c.getErrorStream() : c.getInputStream());
            if (status >= 200 && status < 300) {
                return text.trim().isEmpty() ? new JSONObject() : new JSONObject(text);
            }
            if (status == 404 && emptyOn404) return null;
            throw explain(status, text);
        } catch (ApiError e) {
            throw e;
        } catch (JSONException e) {
            throw new ApiError("FAILED", "Google sent something Pulsewave could not read.");
        } catch (IOException e) {
            throw new ApiError("NETWORK", "Could not reach Google. Check your connection.");
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String read(InputStream in) throws IOException {
        if (in == null) return "";
        try {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int n;
            while ((n = in.read(chunk)) > 0 && buf.size() < 4_000_000) buf.write(chunk, 0, n);
            return new String(buf.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            in.close();
        }
    }

    static ApiError explain(int status, String body) {
        String reason = "";
        String message = "";
        try {
            JSONObject err = new JSONObject(body).optJSONObject("error");
            if (err != null) {
                message = err.optString("message", "");
                JSONArray list = err.optJSONArray("errors");
                if (list != null && list.length() > 0) reason = list.getJSONObject(0).optString("reason", "");
                if (reason.isEmpty()) reason = err.optString("status", "");
            }
        } catch (JSONException ignored) {
            // not JSON: fall through to the generic message
        }
        String lower = (reason + " " + message).toLowerCase();
        if (status == 401) {
            return new ApiError("TOKEN", "Google sign-in expired. Sign in again.");
        }
        if (lower.contains("accessnotconfigured") || lower.contains("service_disabled") || lower.contains("has not been used")
                || lower.contains("is disabled")) {
            return new ApiError("API_DISABLED", "Turn on YouTube Data API v3 in your Google Cloud project, then try again.");
        }
        if (lower.contains("quota") || lower.contains("ratelimit")) {
            return new ApiError("QUOTA", "Google's daily limit for this app is used up. Try again tomorrow.");
        }
        if (lower.contains("insufficientpermissions") || lower.contains("insufficient authentication scopes")) {
            return new ApiError("PERMISSION", "Allow Pulsewave to use your YouTube account, then sign in again.");
        }
        return new ApiError("FAILED", "Google would not share your subscriptions (error " + status + ").");
    }
}
