package io.github.joekhsib.foqaa;

import ai.onnxruntime.OrtException;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.Base64;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Shows the app's own pages from its assets, and does for them what a web page may not. */
public final class MainActivity extends Activity {
    // Reserved by Google for pages that an app serves to itself.
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/";
    static final String MODELS =
            "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/";
    private static final int PICK_FILES = 1;
    private static final String LAST_PAGE = "last_page";

    private WebView app;
    private WebView browser;
    private LinearLayout browserPane;
    private TextView browserTitle;
    private Button translate;
    private String agent;
    private ValueCallback<Uri[]> picking;
    // Two slices at once: while one waits for its lines, the next is searched.
    private final ExecutorService reading = Executors.newFixedThreadPool(2);
    // These mostly wait: the lines of all of them are shared out over the engine's own workers.
    private final ExecutorService translating = Executors.newFixedThreadPool(6);
    private final Saver saver = new Saver(this);
    private Translator translator;

    private synchronized Translator translator() {
        if (translator == null) {
            translator = new Translator(getApplicationContext(), MODELS, agent, (file, loaded, total) -> {
                String script = "window.onProgress(" + JSONObject.quote(file) + "," + loaded + "," + total + ")";
                runOnUiThread(() -> app.evaluateJavascript(script, null));
            });
        }
        return translator;
    }

    private TextReader reader;

    private synchronized TextReader reader() throws OrtException {
        if (reader == null) reader = new TextReader(getAssets());
        return reader;
    }

    @Override
    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        app = new WebView(this);
        app.setBackgroundColor(getColor(R.color.ink));
        WebSettings settings = app.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setTextZoom(100);
        agent = settings.getUserAgentString().replace("; wv", "").replaceAll("Version/\\S+ ", "");
        app.addJavascriptInterface(new Bridge(), "Foqaa");
        app.setWebViewClient(new AppPages());
        app.setWebChromeClient(new FilePicker());
        root.addView(app);
        setContentView(root);

        reading.execute(() -> {
            try {
                reader().warmUp();
            } catch (Throwable error) { // Reading will report it, and the page has another way.
                Log.e("Foqaa", "warm up", error);
            }
        });

        String shared = sharedText(getIntent());
        String last = getIntent().getStringExtra(LAST_PAGE);
        if (state != null) app.restoreState(state);
        else if (shared != null) app.loadUrl(HOME + "?url=" + Uri.encode(shared));
        else app.loadUrl(last != null && last.startsWith(HOME) ? last : HOME);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        app.saveState(state);
    }

    @Override
    protected void onDestroy() {
        reading.shutdownNow();
        translating.shutdownNow();
        saver.abandon();
        super.onDestroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String shared = sharedText(intent);
        if (shared == null) return;
        closeBrowser();
        app.loadUrl(HOME + "?url=" + Uri.encode(shared));
    }

    private static String sharedText(Intent intent) {
        return intent != null && Intent.ACTION_SEND.equals(intent.getAction()) ? intent.getStringExtra(Intent.EXTRA_TEXT) : null;
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (browserPane != null && browserPane.getVisibility() == View.VISIBLE) {
            if (browser.canGoBack()) browser.goBack();
            else closeBrowser();
        } else if (app.canGoBack()) {
            app.goBack();
        } else {
            super.onBackPressed();
        }
    }

    /** What the app's pages can ask of the phone. Only they see it: the site browser is a separate view. */
    private final class Bridge {
        @JavascriptInterface
        public void browse(String address) {
            runOnUiThread(() -> openBrowser(address));
        }

        /** Web pages can't read the clipboard inside an app. Called only when "paste" is tapped. */
        @JavascriptInterface
        public String clipboard() {
            ClipData copied = getSystemService(ClipboardManager.class).getPrimaryClip();
            CharSequence text = copied == null || copied.getItemCount() == 0 ? null : copied.getItemAt(0).coerceToText(MainActivity.this);
            return text == null ? "" : text.toString();
        }

        /** Reads one slice of the strip. The answer goes to window.onRead(id, answer). */
        @JavascriptInterface
        public void read(int id, String picture, String language, boolean findOnly) {
            reading.execute(() -> {
                String answer;
                try {
                    byte[] bytes = Base64.decode(picture, Base64.DEFAULT);
                    Bitmap page = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                    answer = reader().read(page, language, findOnly).toString();
                    page.recycle();
                } catch (Throwable error) { // A missing native library is an Error, and the page has a slower way to read.
                    Log.e("Foqaa", "read", error);
                    answer = "{\"error\":" + JSONObject.quote(String.valueOf(error)) + "}";
                }
                String script = "window.onRead(" + id + "," + answer + ")";
                runOnUiThread(() -> app.evaluateJavascript(script, null));
            });
        }

        /** Translates lines with one model. The answer goes to window.onTranslated(id, answer). */
        @JavascriptInterface
        public void translate(int id, String request) {
            translating.execute(() -> {
                String answer;
                try {
                    answer = translator().translate(new JSONObject(request)).toString();
                } catch (Throwable error) { // As with reading, the page has a slower way.
                    Log.e("Foqaa", "translate", error);
                    answer = "{\"error\":" + JSONObject.quote(String.valueOf(error)) + "}";
                }
                String script = "window.onTranslated(" + id + "," + answer + ")";
                runOnUiThread(() -> app.evaluateJavascript(script, null));
            });
        }

        /** Empty when all went well, "permission" when the person was asked first, "failed" otherwise. */
        @JavascriptInterface
        public String save(String step, String first, String second) {
            try {
                switch (step) {
                    case "start": return saver.start(first, second);
                    case "write": saver.write(first); return "";
                    case "finish": saver.finish(); return "";
                    default: saver.abandon(); return "";
                }
            } catch (IOException | RuntimeException error) {
                Log.e("Foqaa", "save", error);
                saver.abandon();
                return "failed";
            }
        }

        @JavascriptInterface
        public void share() {
            runOnUiThread(saver::share);
        }
    }

    private final class AppPages extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!HOST.equals(url.getHost())) return null;
            String path = url.getPath() == null ? "/" : url.getPath();
            try {
                switch (path) {
                    case "/api/page": return page(url.getQueryParameter("url"));
                    case "/api/image": return later(url.getQueryParameter("url"), url.getQueryParameter("from"), "image/avif,image/webp,image/*,*/*;q=0.5", true);
                    case "/api/model": return later(MODELS + url.getQueryParameter("path"), null, "*/*", false);
                    default: return asset(path.equals("/") ? "/index.html" : path);
                }
            } catch (IOException | RuntimeException error) {
                return reply("text/plain", 502, "Failed", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (HOST.equals(request.getUrl().getHost())) return false;
            // A link out of the app, such as the owner's Telegram.
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
            } catch (ActivityNotFoundException nothingOpensIt) {
                Log.w("Foqaa", "no app for " + request.getUrl());
            }
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            return restart();
        }
    }

    /** The phone took the page's process away, usually for want of memory. Without this the whole app would close. */
    private boolean restart() {
        String open = app.getUrl();
        getIntent().setAction(Intent.ACTION_MAIN);
        getIntent().putExtra(LAST_PAGE, open);
        finish();
        startActivity(getIntent());
        return true;
    }

    private WebResourceResponse asset(String path) throws IOException {
        InputStream stream;
        try {
            stream = getAssets().open("www" + path);
        } catch (IOException missing) {
            return reply("text/plain", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
        }
        return reply(type(path), 200, "OK", new HashMap<>(), stream);
    }

    private WebResourceResponse page(String address) throws IOException {
        HttpURLConnection connection = Web.open(address, null, "text/html,application/xhtml+xml,*/*;q=0.8", agent);
        int status = connection.getResponseCode();
        Map<String, String> headers = new HashMap<>();
        headers.put("X-Final-Url", connection.getURL().toString());
        String contentType = connection.getContentType();
        headers.put("X-Type", contentType == null ? "" : contentType);
        InputStream body = status < 400 ? connection.getInputStream() : connection.getErrorStream();
        boolean picture = contentType != null && contentType.startsWith("image/");
        String html = body == null || picture ? "" : Web.text(Web.read(body, 8_000_000), contentType);
        connection.disconnect();
        return reply("text/html", status, "Page", headers, new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
    }

    /** Answers at once and connects when the page starts to read. A failure reaches the page as a broken file. */
    private WebResourceResponse later(String address, String referer, String accept, boolean keep) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", keep ? "private, max-age=604800" : "no-store");
        return reply("application/octet-stream", 200, "OK", headers, new LazyStream(() -> {
            HttpURLConnection connection = Web.open(address, referer, accept, agent);
            int status = connection.getResponseCode();
            if (status != 200) throw new IOException("HTTP " + status + " for " + address);
            return connection.getInputStream();
        }));
    }

    private static WebResourceResponse reply(String type, int status, String reason, Map<String, String> headers, InputStream body) {
        headers.put("Cross-Origin-Opener-Policy", "same-origin");
        headers.put("Cross-Origin-Embedder-Policy", "require-corp");
        headers.put("Cross-Origin-Resource-Policy", "same-origin");
        boolean text = type.startsWith("text/") || type.equals("application/json");
        return new WebResourceResponse(type, text ? "utf-8" : null, status, reason, headers, body);
    }

    private static String type(String path) {
        switch (path.substring(path.lastIndexOf('.') + 1)) {
            case "html": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json": return "application/json";
            case "webmanifest": return "application/manifest+json";
            case "wasm": return "application/wasm";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "txt": return "text/plain";
            case "woff2": return "font/woff2";
            case "woff": return "font/woff";
            default: return "application/octet-stream";
        }
    }

    /** A plain browser for sites that want to see one. Its button hands the open page to the app. */
    @SuppressLint("SetJavaScriptEnabled")
    private void openBrowser(String address) {
        if (browserPane == null) {
            float unit = getResources().getDisplayMetrics().density;
            browserPane = new LinearLayout(this);
            browserPane.setOrientation(LinearLayout.VERTICAL);
            browserPane.setBackgroundColor(getColor(R.color.ink));

            LinearLayout bar = new LinearLayout(this);
            bar.setGravity(Gravity.CENTER_VERTICAL);
            bar.setPadding((int) (6 * unit), (int) (6 * unit), (int) (6 * unit), (int) (6 * unit));
            Button close = new Button(this);
            close.setText("✕");
            close.setContentDescription(getString(R.string.close));
            close.setTextColor(Color.WHITE);
            close.setBackgroundColor(Color.TRANSPARENT);
            close.setOnClickListener(view -> closeBrowser());
            browserTitle = new TextView(this);
            browserTitle.setTextColor(0xFFB8B8B8);
            browserTitle.setSingleLine(true);
            browserTitle.setEllipsize(TextUtils.TruncateAt.END);
            browserTitle.setTextDirection(View.TEXT_DIRECTION_LTR);
            translate = new Button(this);
            translate.setText(R.string.translate);
            translate.setAllCaps(false);
            translate.setTextColor(getColor(R.color.ink));
            translate.setBackgroundTintList(ColorStateList.valueOf(Color.WHITE));
            translate.setOnClickListener(view -> takePage());
            bar.addView(close, new LinearLayout.LayoutParams((int) (52 * unit), (int) (52 * unit)));
            bar.addView(browserTitle, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
            bar.addView(translate, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, (int) (52 * unit)));

            browser = new WebView(this);
            WebSettings settings = browser.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setLoadWithOverviewMode(true);
            settings.setUseWideViewPort(true);
            settings.setAllowFileAccess(false);
            settings.setUserAgentString(agent);
            CookieManager.getInstance().setAcceptCookie(true);
            browser.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    String scheme = request.getUrl().getScheme();
                    return !"https".equals(scheme) && !"http".equals(scheme);
                }

                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    return restart();
                }

                @Override
                public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
                    browserTitle.setText(Uri.parse(url).getHost());
                }
            });
            browserPane.addView(bar);
            browserPane.addView(browser, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
            addContentView(browserPane, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        }
        browserPane.setVisibility(View.VISIBLE);
        browser.onResume();
        Uri uri = Uri.parse(address);
        boolean web = "https".equals(uri.getScheme()) || "http".equals(uri.getScheme());
        browser.loadUrl(web ? address : "https://www.google.com/search?q=" + Uri.encode(address));
    }

    private void takePage() {
        translate.setEnabled(false);
        translate.setText(R.string.reading);
        String address = JSONObject.quote(browser.getUrl() == null ? "" : browser.getUrl());
        browser.evaluateJavascript("document.documentElement.outerHTML", html -> {
            translate.setEnabled(true);
            translate.setText(R.string.translate);
            // The result is already a quoted JSON string, which is also a JavaScript one.
            app.evaluateJavascript("window.receivePage(" + address + "," + html + ")", null);
            closeBrowser();
        });
    }

    private void closeBrowser() {
        if (browserPane == null || browserPane.getVisibility() != View.VISIBLE) return;
        browserPane.setVisibility(View.GONE);
        browser.stopLoading();
        browser.onPause();
        browser.loadUrl("about:blank");
        browser.clearHistory();
    }

    private final class FilePicker extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picking != null) picking.onReceiveValue(null);
            picking = callback;
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(intent, PICK_FILES);
            return true;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILES || picking == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            ClipData several = data.getClipData();
            if (several != null) {
                files = new Uri[several.getItemCount()];
                for (int index = 0; index < files.length; index++) files[index] = several.getItemAt(index).getUri();
            } else if (data.getData() != null) {
                files = new Uri[] {data.getData()};
            }
        }
        picking.onReceiveValue(files);
        picking = null;
    }
}
