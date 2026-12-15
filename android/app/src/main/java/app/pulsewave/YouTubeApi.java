package app.pulsewave;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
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
    private static final Pattern THREAD_ID = Pattern.compile("^[\\w.-]{1,120}$");
    private static final long MAX_UPLOAD = 256L * 1024 * 1024 * 1024; // YouTube's own limit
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

    /** Where a finished upload stands: called with the bytes sent so far. */
    interface Progress {
        void onProgress(long sent, long total);
    }

    /** Subscriber counts for channels: [{"id", "count"}], count is -1 when the channel hides it. */
    JSONArray counts(String token, List<String> ids) throws ApiError {
        JSONArray out = new JSONArray();
        try {
            for (int from = 0; from < ids.size(); from += 50) {
                StringBuilder q = new StringBuilder();
                for (String id : ids.subList(from, Math.min(ids.size(), from + 50))) {
                    if (CHANNEL_ID.matcher(id).matches()) q.append(q.length() > 0 ? "," : "").append(id);
                }
                if (q.length() == 0) continue;
                JSONObject j = get("/channels?part=statistics&maxResults=50&id=" + q, token, true);
                JSONArray items = j == null ? null : j.optJSONArray("items");
                if (items == null) continue;
                for (int i = 0; i < items.length(); i++) {
                    JSONObject item = items.getJSONObject(i);
                    String id = item.optString("id", "");
                    if (!CHANNEL_ID.matcher(id).matches()) continue;
                    JSONObject stats = item.optJSONObject("statistics");
                    long count = -1;
                    if (stats != null && !stats.optBoolean("hiddenSubscriberCount", false)) {
                        count = stats.optLong("subscriberCount", -1);
                    }
                    JSONObject one = new JSONObject();
                    one.put("id", id);
                    one.put("count", count);
                    out.put(one);
                }
            }
            return out;
        } catch (JSONException e) {
            throw new ApiError("FAILED", "Google sent something Pulsewave could not read.");
        }
    }

    /** The top comments on a video, most relevant first. An empty list when there are none. */
    JSONArray comments(String token, String videoId) throws ApiError {
        if (!VIDEO_ID.matcher(videoId).matches()) throw new ApiError("FAILED", "That video has no comments to show.");
        JSONArray out = new JSONArray();
        try {
            JSONObject j = get("/commentThreads?part=snippet&order=relevance&maxResults=25&textFormat=plainText&videoId=" + videoId, token, true);
            JSONArray items = j == null ? null : j.optJSONArray("items");
            if (items == null) return out;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.getJSONObject(i);
                String id = item.optString("id", "");
                JSONObject thread = item.optJSONObject("snippet");
                JSONObject top = thread == null ? null : thread.optJSONObject("topLevelComment");
                JSONObject s = top == null ? null : top.optJSONObject("snippet");
                if (s == null || !THREAD_ID.matcher(id).matches()) continue;
                JSONObject one = new JSONObject();
                one.put("id", id);
                one.put("author", clean(s.optString("authorDisplayName", "")));
                one.put("avatar", imageUrl(s.optString("authorProfileImageUrl", "")));
                one.put("text", cleanText(s.optString("textDisplay", ""), 2000));
                one.put("likes", s.optLong("likeCount", 0));
                one.put("at", s.optString("publishedAt", "").replaceAll("[^0-9TZ:.+-]", ""));
                out.put(one);
            }
            return out;
        } catch (JSONException e) {
            throw new ApiError("FAILED", "Google sent something Pulsewave could not read.");
        }
    }

    /** Posts a top-level comment as the signed-in person. */
    JSONObject comment(String token, String videoId, String text) throws ApiError {
        if (!VIDEO_ID.matcher(videoId).matches()) throw new ApiError("FAILED", "That video cannot take comments.");
        if (text == null || text.length() > 10000) throw new ApiError("FAILED", "Comments can be up to 10,000 characters.");
        String t = cleanText(text, 10000).trim();
        if (t.isEmpty()) throw new ApiError("FAILED", "Write a comment first.");
        try {
            JSONObject comment = new JSONObject().put("snippet", new JSONObject().put("textOriginal", t));
            JSONObject snippet = new JSONObject().put("videoId", videoId).put("topLevelComment", comment);
            JSONObject body = new JSONObject().put("snippet", snippet);
            JSONObject j = request("POST", "/commentThreads?part=snippet", token, false, body.toString());
            JSONObject out = new JSONObject();
            out.put("id", j.optString("id", ""));
            out.put("text", t);
            return out;
        } catch (JSONException e) {
            throw new ApiError("FAILED", "Google sent something Pulsewave could not read.");
        }
    }

    /**
     * Checks and cleans what the person typed for an upload. Returns the body YouTube expects.
     * Privacy starts as Private, so nothing is public until the person changes it on YouTube or here.
     */
    static JSONObject uploadBody(String raw) throws ApiError {
        try {
            JSONObject in = new JSONObject(raw == null ? "{}" : raw);
            String title = cleanText(in.optString("title", ""), 100).trim();
            if (title.isEmpty()) throw new ApiError("FAILED", "Give your video a title.");
            String privacy = in.optString("privacy", "private");
            if (!("public".equals(privacy) || "unlisted".equals(privacy))) privacy = "private";
            String category = in.optString("category", "22");
            if (!category.matches("^\\d{1,2}$")) category = "22";
            JSONArray tags = new JSONArray();
            int total = 0;
            JSONArray given = in.optJSONArray("tags");
            if (given != null) {
                for (int i = 0; i < given.length() && i < 30; i++) {
                    String tag = cleanText(given.optString(i, ""), 30).replace(",", " ").trim();
                    if (tag.isEmpty()) continue;
                    total += tag.length() + 1;
                    if (total > 480) break; // YouTube allows 500 characters of tags in all
                    tags.put(tag);
                }
            }
            JSONObject snippet = new JSONObject()
                    .put("title", title)
                    .put("description", cleanText(in.optString("description", ""), 5000))
                    .put("categoryId", category);
            if (tags.length() > 0) snippet.put("tags", tags);
            JSONObject status = new JSONObject()
                    .put("privacyStatus", privacy)
                    .put("selfDeclaredMadeForKids", in.optBoolean("madeForKids", false));
            return new JSONObject().put("snippet", snippet).put("status", status);
        } catch (JSONException e) {
            throw new ApiError("FAILED", "Those upload details could not be read.");
        }
    }

    /**
     * Uploads one video with YouTube's resumable upload. The whole file goes in one stream, so a dropped
     * connection means starting again. Returns the new video's id.
     */
    String upload(String token, JSONObject meta, String mime, InputStream in, long length, Progress progress) throws ApiError {
        if (length <= 0 || length > MAX_UPLOAD) throw new ApiError("FAILED", "That video cannot be uploaded (it is empty or too large).");
        String uploadBase = base.replace("/youtube/v3", "/upload/youtube/v3");
        String location = null;
        HttpURLConnection c = null;
        try {
            byte[] start = meta.toString().getBytes(StandardCharsets.UTF_8);
            c = (HttpURLConnection) new URL(uploadBase + "/videos?uploadType=resumable&part=snippet,status").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(15000);
            c.setReadTimeout(60000);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            c.setRequestProperty("X-Upload-Content-Type", mime);
            c.setRequestProperty("X-Upload-Content-Length", Long.toString(length));
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(start.length);
            c.getOutputStream().write(start);
            c.getOutputStream().close();
            int status = c.getResponseCode();
            if (status < 200 || status >= 300) throw explain(status, read(c.getErrorStream()));
            location = c.getHeaderField("Location");
        } catch (ApiError e) {
            throw e;
        } catch (IOException e) {
            throw new ApiError("NETWORK", "Could not reach Google. Check your connection.");
        } finally {
            if (c != null) c.disconnect();
        }
        // the upload goes only to the same server that answered (Google's, in the app)
        int slashes = base.indexOf("//");
        int end = slashes < 0 ? -1 : base.indexOf('/', slashes + 2);
        String origin = end < 0 ? base : base.substring(0, end);
        if (location == null || !location.startsWith(origin + "/")) throw new ApiError("FAILED", "YouTube did not open the upload.");

        c = null;
        try {
            c = (HttpURLConnection) new URL(location).openConnection();
            c.setRequestMethod("PUT");
            c.setConnectTimeout(15000);
            c.setReadTimeout(120000);
            c.setRequestProperty("Content-Type", mime);
            c.setDoOutput(true);
            c.setFixedLengthStreamingMode(length);
            OutputStream out = c.getOutputStream();
            byte[] buf = new byte[256 * 1024];
            long sent = 0;
            long lastPct = -2;
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                sent += n;
                long pct = sent * 100 / length;
                if (progress != null && pct >= lastPct + 2) {
                    progress.onProgress(sent, length);
                    lastPct = pct;
                }
            }
            out.close();
            int status = c.getResponseCode();
            String text = read(status >= 400 ? c.getErrorStream() : c.getInputStream());
            if (status < 200 || status >= 300) throw explain(status, text);
            String id = new JSONObject(text).optString("id", "");
            if (!VIDEO_ID.matcher(id).matches()) throw new ApiError("FAILED", "YouTube did not return the new video.");
            return id;
        } catch (ApiError e) {
            throw e;
        } catch (JSONException e) {
            throw new ApiError("FAILED", "YouTube sent something Pulsewave could not read.");
        } catch (IOException e) {
            throw new ApiError("NETWORK", "The upload was interrupted. Check your connection and try again.");
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String imageUrl(String url) {
        return url != null && IMAGE_URL.matcher(url).matches() ? url : "";
    }

    /** Keeps line breaks, drops other control characters, and caps the length. */
    static String cleanText(String s, int max) {
        String t = s == null ? "" : s.replaceAll("[\\p{Cntrl}&&[^\\n]]", " ");
        return t.length() > max ? t.substring(0, max) : t;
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
        return request(method, path, token, emptyOn404, null);
    }

    private JSONObject request(String method, String path, String token, boolean emptyOn404, String json) throws ApiError {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base + path).openConnection();
            c.setRequestMethod(method);
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("Accept", "application/json");
            if (json != null) {
                byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(bytes.length);
                c.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                c.getOutputStream().write(bytes);
                c.getOutputStream().close();
            } else if ("POST".equals(method)) {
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
        if (lower.contains("commentsdisabled")) {
            return new ApiError("COMMENTS_OFF", "Comments are turned off for this video.");
        }
        if (lower.contains("uploadlimitexceeded") || lower.contains("uploadlimit")) {
            return new ApiError("QUOTA", "YouTube's upload limit for this account is reached for now. Try again later.");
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
