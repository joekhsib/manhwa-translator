package io.github.joekhsib.foqaa;

import java.io.IOException;
import java.io.InputStream;

/**
 * Connects on the first read. The page asks for its files one after another on
 * a single thread, but reads them side by side, so waiting for a site there
 * would hold up every other image.
 */
final class LazyStream extends InputStream {
    interface Opener {
        InputStream open() throws IOException;
    }

    private final Opener opener;
    private InputStream stream;

    LazyStream(Opener opener) {
        this.opener = opener;
    }

    private InputStream stream() throws IOException {
        if (stream == null) stream = opener.open();
        return stream;
    }

    @Override
    public int read() throws IOException {
        return stream().read();
    }

    @Override
    public int read(byte[] buffer, int offset, int length) throws IOException {
        return stream().read(buffer, offset, length);
    }

    @Override
    public void close() throws IOException {
        if (stream != null) stream.close();
    }
}
