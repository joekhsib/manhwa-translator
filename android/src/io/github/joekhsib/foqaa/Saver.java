package io.github.joekhsib.foqaa;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

/** Writes a finished chapter into the phone's Downloads folder, piece by piece. */
final class Saver {
    private static final String FOLDER = "Foqaa";

    private final Activity activity;
    private OutputStream out;
    private Uri target;
    private File file;
    private String type;
    private volatile Uri saved;

    Saver(Activity activity) {
        this.activity = activity;
    }

    /** Empty when ready to write; "permission" when an older phone has to ask the person first. */
    synchronized String start(String name, String type) throws IOException {
        abandon();
        this.type = type;
        String clean = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}\\s]+", " ").trim();
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, clean);
            values.put(MediaStore.MediaColumns.MIME_TYPE, type);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            target = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (target == null) throw new IOException("no place to save");
            out = activity.getContentResolver().openOutputStream(target);
            return "";
        }
        if (activity.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(new String[] {Manifest.permission.WRITE_EXTERNAL_STORAGE}, 2);
            return "permission";
        }
        File folder = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), FOLDER);
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("no place to save");
        file = new File(folder, clean);
        out = new FileOutputStream(file);
        return "";
    }

    synchronized void write(String base64) throws IOException {
        if (out == null) throw new IOException("nothing is being saved");
        out.write(Base64.decode(base64, Base64.DEFAULT));
    }

    synchronized void finish() throws IOException {
        if (out == null) throw new IOException("nothing is being saved");
        out.close();
        out = null;
        if (target != null) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            activity.getContentResolver().update(target, values, null, null);
            saved = target;
        } else {
            saved = null;
            MediaScannerConnection.scanFile(activity, new String[] {file.getPath()}, new String[] {type}, (path, uri) -> saved = uri);
        }
        target = null;
        file = null;
    }

    /** Drops a half-written file. */
    synchronized void abandon() {
        try {
            if (out != null) out.close();
        } catch (IOException ignored) {
            // It is being thrown away.
        }
        if (target != null) activity.getContentResolver().delete(target, null, null);
        if (file != null) file.delete();
        out = null;
        target = null;
        file = null;
    }

    void share() {
        Uri uri = saved;
        if (uri == null) return;
        Intent send = new Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        activity.startActivity(Intent.createChooser(send, null));
    }
}
