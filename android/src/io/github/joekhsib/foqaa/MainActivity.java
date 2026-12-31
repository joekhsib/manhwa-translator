package io.github.joekhsib.foqaa;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;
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
import org.json.JSONObject;

/** Shows the app's own pages from its assets, and does for them what a web page may not. */
public final class MainActivity extends Activity {
    // Reserved by Google for pages that an app serves to itself.
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/";
    private static final String MODELS =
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
                    case "/api/image": return stream(url.getQueryParameter("url"), url.getQueryParameter("from"), "image/avif,image/webp,image/*,*/*;q=0.5");
                    case "/api/model": return stream(MODELS + url.getQueryParameter("path"), null, "*/*");
                    default: return asset(path.equals("/") ? "/index.html" : path);
                }
            } catch (IOException | RuntimeException error) {
                return reply("text/plain", 502, "Failed", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !HOST.equals(request.getUrl().getHost());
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

    private WebResourceResponse stream(String address, String referer, String accept) throws IOException {
        HttpURLConnection connection = Web.open(address, referer, accept, agent);
        int status = connection.getResponseCode();
        if (status != 200) throw new IOException("HTTP " + status);
        String type = connection.getContentType();
        Map<String, String> headers = new HashMap<>();
        long length = connection.getContentLengthLong();
        if (length > 0 && connection.getContentEncoding() == null) headers.put("Content-Length", Long.toString(length));
        headers.put("Cache-Control", "private, max-age=604800");
        String plain = type == null ? "application/octet-stream" : type.split(";")[0].trim();
        return reply(plain, 200, "OK", headers, connection.getInputStream());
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
