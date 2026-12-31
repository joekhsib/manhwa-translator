package io.github.joekhsib.foqaa;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Finds and reads lettering with the phone's own processor. The same models and
 * steps as src/ocr/ in the web version, many times faster than inside a page.
 */
final class TextReader {
    private static final int LINE = 48;
    private static final int DETECTOR_WIDTH = 736;

    /** A line of lettering, in the page's pixels. */
    static final class Line {
        final RectF box;
        boolean vertical;
        String text = "";
        float score = 1;

        Line(RectF box) {
            this.box = box;
        }

        Line copy() {
            Line line = new Line(box);
            line.vertical = vertical;
            return line;
        }
    }

    private static final class Alphabet {
        final OrtSession session;
        final String[] characters;

        Alphabet(OrtSession session, String[] characters) {
            this.session = session;
            this.characters = characters;
        }
    }

    private final AssetManager assets;
    private final OrtEnvironment engine = OrtEnvironment.getEnvironment();
    private final int cores = Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors()));
    private final ExecutorService pool = Executors.newFixedThreadPool(cores);
    private OrtSession detector;
    private Alphabet general;
    private Alphabet korean;

    TextReader(AssetManager assets) throws OrtException {
        this.assets = assets;
        engine.setTelemetry(false);
    }

    /** Opens the models ahead of the first page. */
    void warmUp() throws OrtException, IOException {
        detector();
        general();
        korean();
    }

    /** `language` is a code, or "auto". Answers {korean, lines: [{x, y, w, h, vertical, text, score}]}. */
    JSONObject read(Bitmap page, String language, boolean findOnly) throws OrtException, IOException, JSONException {
        List<Line> lines = find(page);
        boolean isKorean = language.equals("ko");
        if (!findOnly && !lines.isEmpty()) {
            if (language.equals("auto")) {
                // The general model knows no Hangul and turns it into look-alikes, so when it is
                // unsure, the Korean model reads the same lines and the surer one wins.
                List<Line> sample = new ArrayList<>(lines);
                sample.sort((a, b) -> Float.compare(b.box.width() * b.box.height(), a.box.width() * a.box.height()));
                sample = sample.subList(0, Math.min(5, sample.size()));
                recognize(general(), page, sample);
                float sure = average(sample);
                if (sure < 0.93f || share(sample, Character.UnicodeScript.HAN) > 0.4f) {
                    List<Line> again = new ArrayList<>();
                    for (Line line : sample) again.add(line.copy());
                    recognize(korean(), page, again);
                    isKorean = share(again, Character.UnicodeScript.HANGUL) > 0.3f && average(again) > sure - 0.05f;
                    if (isKorean) {
                        for (int index = 0; index < again.size(); index++) {
                            sample.get(index).text = again.get(index).text;
                            sample.get(index).score = again.get(index).score;
                        }
                    }
                }
                List<Line> rest = new ArrayList<>(lines);
                rest.removeAll(sample);
                recognize(isKorean ? korean() : general(), page, rest);
            } else {
                recognize(isKorean ? korean() : general(), page, lines);
            }
        }
        JSONArray list = new JSONArray();
        for (Line line : lines) {
            list.put(new JSONObject()
                    .put("x", line.box.left).put("y", line.box.top).put("w", line.box.width()).put("h", line.box.height())
                    .put("vertical", line.vertical).put("text", line.text).put("score", line.score));
        }
        return new JSONObject().put("korean", isKorean).put("lines", list);
    }

    private static float average(List<Line> lines) {
        float sum = 0;
        for (Line line : lines) sum += line.score;
        return lines.isEmpty() ? 0 : sum / lines.size();
    }

    private static float share(List<Line> lines, Character.UnicodeScript script) {
        int letters = 0;
        int found = 0;
        for (Line line : lines) {
            for (int at = 0; at < line.text.length(); at++) {
                char letter = line.text.charAt(at);
                if (!Character.isLetter(letter)) continue;
                letters++;
                if (Character.UnicodeScript.of(letter) == script) found++;
            }
        }
        return letters == 0 ? 0 : (float) found / letters;
    }

    // ---- Finding lines ----

    private List<Line> find(Bitmap page) throws OrtException, IOException {
        float scale = Math.min(1, (float) DETECTOR_WIDTH / page.getWidth());
        int width = Math.max(32, Math.round(page.getWidth() * scale / 32) * 32);
        int height = Math.max(32, Math.round(page.getHeight() * scale / 32) * 32);
        Bitmap small = Bitmap.createScaledBitmap(page, width, height, true);
        int[] pixels = new int[width * height];
        small.getPixels(pixels, 0, width, 0, 0, width, height);
        if (small != page) small.recycle();

        float[] map;
        try (OnnxTensor input = tensor(pixels, width, height, new float[] {0.485f, 0.456f, 0.406f}, new float[] {0.229f, 0.224f, 0.225f});
                OrtSession.Result result = detector().run(Collections.singletonMap(detector().getInputNames().iterator().next(), input))) {
            map = floats((OnnxTensor) result.get(0));
        }
        float across = (float) page.getWidth() / width;
        float down = (float) page.getHeight() / height;
        List<Line> lines = new ArrayList<>();
        int tall = 0;
        for (RectF box : boxes(map, width, height)) {
            lines.add(new Line(new RectF(box.left * across, box.top * down, box.right * across, box.bottom * down)));
            if (box.height() * down > box.width() * across * 1.7f) tall++;
        }
        // On a page that has columns of vertical lettering, shorter boxes count as columns too.
        float ratio = tall > lines.size() / 3f ? 1.15f : 1.7f;
        for (Line line : lines) line.vertical = line.box.height() > line.box.width() * ratio;
        return lines;
    }

    /** Turns the detector's probability map into boxes around lines of text. */
    static List<RectF> boxes(float[] map, int width, int height) {
        boolean[] seen = new boolean[map.length];
        int[] stack = new int[map.length];
        List<RectF> boxes = new ArrayList<>();
        for (int start = 0; start < map.length; start++) {
            if (seen[start] || map[start] < 0.3f) continue;
            int left = width;
            int right = 0;
            int top = height;
            int bottom = 0;
            int count = 0;
            float sum = 0;
            int size = 0;
            seen[start] = true;
            stack[size++] = start;
            while (size > 0) {
                int at = stack[--size];
                int x = at % width;
                int y = at / width;
                count++;
                sum += map[at];
                left = Math.min(left, x);
                right = Math.max(right, x);
                top = Math.min(top, y);
                bottom = Math.max(bottom, y);
                for (int ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
                    for (int nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
                        int next = ny * width + nx;
                        if (seen[next] || map[next] < 0.3f) continue;
                        seen[next] = true;
                        stack[size++] = next;
                    }
                }
            }
            int w = right - left + 1;
            int h = bottom - top + 1;
            if (sum / count < 0.55f || Math.min(w, h) < 4) continue;
            // The detector marks a shrunken core of each line: grow it back.
            float pad = w * h * 1.6f / (2f * (w + h));
            boxes.add(new RectF(Math.max(0, left - pad), Math.max(0, top - pad), Math.min(width, right + 1 + pad), Math.min(height, bottom + 1 + pad)));
        }
        return boxes;
    }

    // ---- Reading lines ----

    /** Each line on a core of its own. */
    private void recognize(Alphabet alphabet, Bitmap page, List<Line> lines) throws OrtException {
        List<Future<?>> work = new ArrayList<>();
        for (Line line : lines) work.add(pool.submit(() -> {
            recognize(alphabet, page, line);
            return null;
        }));
        try {
            for (Future<?> one : work) one.get();
        } catch (ExecutionException error) {
            throw new IllegalStateException(error.getCause());
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(error);
        }
    }

    private void recognize(Alphabet alphabet, Bitmap page, Line line) throws OrtException {
        float along = line.vertical ? line.box.height() : line.box.width();
        float across = line.vertical ? line.box.width() : line.box.height();
        int width = Math.min(3200, Math.max(24, Math.round(along / across * LINE)));

        Matrix place = new Matrix();
        place.setTranslate(-line.box.left, -line.box.top);
        if (line.vertical) {
            // Turned on its side, which the models are trained to read.
            place.postScale(LINE / line.box.width(), width / line.box.height());
            place.postRotate(-90);
            place.postTranslate(0, LINE);
        } else {
            place.postScale(width / line.box.width(), LINE / line.box.height());
        }
        Bitmap strip = Bitmap.createBitmap(width, LINE, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(strip);
        canvas.drawColor(Color.WHITE);
        canvas.drawBitmap(page, place, new Paint(Paint.FILTER_BITMAP_FLAG));
        int[] pixels = new int[width * LINE];
        strip.getPixels(pixels, 0, width, 0, 0, width, LINE);
        strip.recycle();

        float[] half = {0.5f, 0.5f, 0.5f};
        try (OnnxTensor input = tensor(pixels, width, LINE, half, half);
                OrtSession.Result result = alphabet.session.run(Collections.singletonMap(alphabet.session.getInputNames().iterator().next(), input))) {
            OnnxTensor output = (OnnxTensor) result.get(0);
            long[] shape = output.getInfo().getShape();
            decode(output.getFloatBuffer(), (int) shape[1], (int) shape[2], alphabet.characters, line);
        }
    }

    /** Greedy CTC decoding. Class 0 is the blank; the last class is a space. */
    private static void decode(FloatBuffer scores, int steps, int classes, String[] characters, Line line) {
        StringBuilder text = new StringBuilder();
        float[] row = new float[classes];
        int previous = 0;
        float sum = 0;
        int kept = 0;
        for (int step = 0; step < steps; step++) {
            scores.get(row);
            int best = 0;
            for (int index = 1; index < classes; index++) if (row[index] > row[best]) best = index;
            if (best != 0 && best != previous) {
                text.append(best == classes - 1 ? " " : best <= characters.length ? characters[best - 1] : "");
                sum += row[best];
                kept++;
            }
            previous = best;
        }
        line.text = text.toString().replaceAll("\\s+", " ").trim();
        line.score = kept == 0 ? 0 : sum / kept;
    }

    // ---- Engine ----

    /** Pixels to the planar BGR numbers that the models expect. */
    private OnnxTensor tensor(int[] pixels, int width, int height, float[] mean, float[] deviation) throws OrtException {
        FloatBuffer values = ByteBuffer.allocateDirect(pixels.length * 3 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        for (int channel = 0; channel < 3; channel++) {
            int shift = channel * 8; // Blue is the lowest byte.
            float scale = 1 / (255 * deviation[channel]);
            float offset = mean[channel] / deviation[channel];
            for (int pixel : pixels) values.put(((pixel >> shift) & 255) * scale - offset);
        }
        values.rewind();
        return OnnxTensor.createTensor(engine, values, new long[] {1, 3, height, width});
    }

    private static float[] floats(OnnxTensor tensor) {
        FloatBuffer buffer = tensor.getFloatBuffer();
        float[] values = new float[buffer.remaining()];
        buffer.get(values);
        return values;
    }

    private OrtSession open(String name, int threads) throws OrtException, IOException {
        byte[] model;
        try (InputStream stream = assets.open("www/engine/" + name)) {
            model = Web.read(stream, 64_000_000);
        }
        try (OrtSession.SessionOptions options = new OrtSession.SessionOptions()) {
            options.setIntraOpNumThreads(threads);
            options.setInterOpNumThreads(1);
            options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            return engine.createSession(model, options);
        }
    }

    private Alphabet alphabet(String name) throws OrtException, IOException {
        try (InputStream stream = assets.open("www/engine/" + name + ".json")) {
            JSONArray list = new JSONArray(new String(Web.read(stream, 4_000_000), "UTF-8"));
            String[] characters = new String[list.length()];
            for (int index = 0; index < characters.length; index++) characters[index] = list.getString(index);
            return new Alphabet(open(name + ".onnx", 1), characters);
        } catch (JSONException error) {
            throw new IOException(error);
        }
    }

    private synchronized OrtSession detector() throws OrtException, IOException {
        if (detector == null) detector = open("detect.onnx", cores);
        return detector;
    }

    private synchronized Alphabet general() throws OrtException, IOException {
        if (general == null) general = alphabet("read-general");
        return general;
    }

    private synchronized Alphabet korean() throws OrtException, IOException {
        if (korean == null) korean = alphabet("read-korean");
        return korean;
    }
}
