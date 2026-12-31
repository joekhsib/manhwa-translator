package io.github.joekhsib.foqaa;

import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.locks.ReadWriteLock;
import java.util.concurrent.locks.ReentrantReadWriteLock;
import java.util.zip.GZIPInputStream;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Translates with Mozilla's models on the phone's own processor. The same engine
 * and models as src/mt/ in the web version, without a page around them.
 */
final class Translator {
    interface Progress {
        void at(String file, long loaded, long total);
    }

    private static final String SETTINGS = "beam-size: 1\nnormalize: 1.0\nword-penalty: 0\nmax-length-break: 128\n"
            + "mini-batch-words: 256\nworkspace: 32\nmax-length-factor: 2.0\nskip-cost: true\ncpu-threads: 1\n"
            + "quiet: true\nquiet-translation: true\ngemm-precision: int8shiftAlphaAll\nalignment: soft\n"
            // The vocabularies come from memory, but the engine still looks their names up.
            + "vocabs: [source.spm, target.spm]\n";
    private static final String LAST = "en-ar";

    private final Context context;
    private final String store;
    private final String agent;
    private final Progress progress;
    private final int workers;
    private final ReadWriteLock use = new ReentrantReadWriteLock();
    private final Map<String, Long> open = new HashMap<>();
    private final SharedPreferences notes;
    private final String attempts;
    private volatile boolean unproven;
    private long service;

    static {
        System.loadLibrary("foqaa");
    }

    private static native long start(int workers);

    private static native long open(String settings, byte[][] files, int workers);

    private static native byte[][] translate(long service, long model, byte[][] lines);

    private static native void close(long service, long model);

    Translator(Context context, String store, String agent, Progress progress) {
        this.context = context;
        this.store = store;
        this.agent = agent;
        this.progress = progress;
        ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        context.getSystemService(ActivityManager.class).getMemoryInfo(memory);
        notes = context.getSharedPreferences("translator", Context.MODE_PRIVATE);
        attempts = "attempts since " + installed(context);
        // Every worker holds its own copy of the models, about 200 MB for each.
        workers = memory.totalMem > 3_400_000_000L && Runtime.getRuntime().availableProcessors() >= 6 ? 2 : 1;
    }

    /** `request` is {pair, sha256, files: [{path, size}], lines: [text]}. Several may run at once. */
    JSONObject translate(JSONObject request) throws JSONException, IOException {
        String pair = request.getString("pair");
        JSONArray list = request.getJSONArray("lines");
        byte[][] lines = new byte[list.length()][];
        for (int index = 0; index < lines.length; index++) lines[index] = list.getString(index).getBytes(StandardCharsets.UTF_8);

        // Should the engine ever take the app down with it, the page translates from then on.
        if (notes.getInt(attempts, 0) >= 2) throw new IOException("the engine does not run on this phone");
        byte[][] answers;
        for (;;) {
            use.readLock().lock();
            try {
                Long model = open.get(pair);
                if (model != null) {
                    answers = translate(service, model, lines);
                    break;
                }
            } finally {
                use.readLock().unlock();
            }
            open(pair, request);
        }
        if (unproven) {
            unproven = false;
            notes.edit().remove(attempts).apply();
        }
        JSONArray out = new JSONArray();
        for (byte[] answer : answers) out.put(new String(answer, StandardCharsets.UTF_8));
        return new JSONObject().put("lines", out);
    }

    private void open(String pair, JSONObject request) throws JSONException, IOException {
        // One download at a time, and without holding up lines that are already on their way.
        synchronized (this) {
            use.readLock().lock();
            try {
                if (open.containsKey(pair)) return;
            } finally {
                use.readLock().unlock();
            }
            JSONArray wanted = request.getJSONArray("files");
            byte[][] files = new byte[wanted.length()][];
            for (int index = 0; index < files.length; index++) {
                JSONObject file = wanted.getJSONObject(index);
                files[index] = unpack(packed(file.getString("path"), file.getLong("size")));
            }
            if (!hash(files[0]).equals(request.getString("sha256"))) {
                for (int index = 0; index < files.length; index++) kept(wanted.getJSONObject(index).getString("path")).delete();
                throw new IOException("the model for " + pair + " is damaged");
            }
            notes.edit().putInt(attempts, notes.getInt(attempts, 0) + 1).commit();
            unproven = true;
            use.writeLock().lock();
            try {
                if (service == 0) service = start(workers);
                // English to Arabic stays; of the source languages only the one in use.
                if (!pair.equals(LAST)) {
                    open.entrySet().removeIf(entry -> {
                        if (entry.getKey().equals(LAST)) return false;
                        close(service, entry.getValue());
                        return true;
                    });
                }
                open.put(pair, open(SETTINGS, files, workers));
            } finally {
                use.writeLock().unlock();
            }
        }
    }

    private static long installed(Context context) {
        try {
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).lastUpdateTime;
        } catch (PackageManager.NameNotFoundException impossible) {
            return 0;
        }
    }

    /** From the app itself, from an earlier download, or from Mozilla's storage. */
    private byte[] packed(String path, long size) throws IOException {
        try (InputStream carried = context.getAssets().open("www/" + path)) {
            return Web.read(carried, 80_000_000);
        } catch (IOException notCarried) {
            // Most languages are downloaded when they are first needed.
        }
        File file = kept(path);
        if (file.length() == size) {
            try (InputStream stream = new FileInputStream(file)) {
                return Web.read(stream, 80_000_000);
            }
        }
        HttpURLConnection connection = Web.open(store + path, null, "*/*", agent);
        if (connection.getResponseCode() != 200) throw new IOException("HTTP " + connection.getResponseCode() + " for " + path);
        File partial = new File(file.getPath() + ".part");
        file.getParentFile().mkdirs();
        try (InputStream stream = connection.getInputStream();
                FileOutputStream out = new FileOutputStream(partial)) {
            byte[] buffer = new byte[65_536];
            long loaded = 0;
            long told = 0;
            for (int count; (count = stream.read(buffer)) != -1; ) {
                out.write(buffer, 0, count);
                loaded += count;
                if (loaded - told > 400_000 || loaded == size) {
                    told = loaded;
                    progress.at(path, loaded, size);
                }
            }
        }
        if (partial.length() != size || !partial.renameTo(file)) throw new IOException("incomplete download: " + path);
        try (InputStream stream = new FileInputStream(file)) {
            return Web.read(stream, 80_000_000);
        }
    }

    private File kept(String path) {
        return new File(context.getFilesDir(), path);
    }

    private static byte[] unpack(byte[] packed) throws IOException {
        try (InputStream stream = new GZIPInputStream(new ByteArrayInputStream(packed), 65_536)) {
            return Web.read(stream, 160_000_000);
        }
    }

    private static String hash(byte[] bytes) {
        try {
            StringBuilder text = new StringBuilder();
            for (byte part : MessageDigest.getInstance("SHA-256").digest(bytes)) text.append(String.format("%02x", part));
            return text.toString();
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
