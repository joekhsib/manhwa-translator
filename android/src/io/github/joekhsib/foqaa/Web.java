package io.github.joekhsib.foqaa;

import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Fetches pages and images the way the phone's own browser would. */
final class Web {
    private static final Pattern CHARSET = Pattern.compile("charset=[\"']?([\\w-]+)", Pattern.CASE_INSENSITIVE);

    private Web() {}

    static HttpURLConnection open(String address, String referer, String accept, String agent) throws IOException {
        URL url = new URL(address);
        for (int hop = 0; hop < 6; hop++) {
            String scheme = url.getProtocol();
            if (!scheme.equals("https") && !scheme.equals("http")) throw new IOException("not a web address");
            HttpURLConnection connection = (HttpURLConnection) url.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(20_000);
            connection.setReadTimeout(30_000);
            connection.setRequestProperty("User-Agent", agent);
            connection.setRequestProperty("Accept", accept);
            connection.setRequestProperty("Accept-Language", "ko,en;q=0.9,ar;q=0.8");
            if (referer != null && !referer.isEmpty()) connection.setRequestProperty("Referer", referer);
            // The cookies that the site gave the built-in browser, such as a sign-in.
            String cookies = CookieManager.getInstance().getCookie(url.toString());
            if (cookies != null) connection.setRequestProperty("Cookie", cookies);

            int status = connection.getResponseCode();
            String next = connection.getHeaderField("Location");
            if (status < 300 || status >= 400 || next == null) return connection;
            connection.disconnect();
            url = new URL(url, next);
        }
        throw new IOException("too many redirects");
    }

    static byte[] read(InputStream stream, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[16_384];
        for (int count; (count = stream.read(buffer)) != -1; ) {
            out.write(buffer, 0, count);
            if (out.size() > limit) throw new IOException("too large");
        }
        return out.toByteArray();
    }

    /** Older Korean and Japanese sites aren't in UTF-8. */
    static String text(byte[] bytes, String contentType) {
        Matcher named = CHARSET.matcher(contentType == null ? "" : contentType);
        if (!named.find()) named = CHARSET.matcher(new String(bytes, 0, Math.min(bytes.length, 2048), StandardCharsets.ISO_8859_1));
        else return new String(bytes, charset(named.group(1)));
        return new String(bytes, named.find() ? charset(named.group(1)) : StandardCharsets.UTF_8);
    }

    private static Charset charset(String name) {
        try {
            return Charset.forName(name);
        } catch (IllegalArgumentException unknown) {
            return StandardCharsets.UTF_8;
        }
    }
}
