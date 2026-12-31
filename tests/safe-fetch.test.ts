import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { decodeHtml, FetchProblem, isPrivateAddress, parseHttpUrl, safeFetch, sniffImage } from "../netlify/lib/safe-fetch.ts";

let server: http.Server;
let port = 0;
before(async () => {
  server = http.createServer((_, response) => response.end("secret")).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
});
after(() => server.close());

test("links to private places are refused", () => {
  for (const url of ["http://127.0.0.1/", "http://10.1.2.3/", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://localhost/", "http://2130706433/", "http://0x7f.1/", "http://db.internal/"]) {
    assert.throws(() => parseHttpUrl(url), FetchProblem, url);
  }
  for (const url of ["ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "http://user:pw@example.com/", "nonsense"]) {
    assert.throws(() => parseHttpUrl(url), FetchProblem, url);
  }
  assert.equal(parseHttpUrl("https://example.com/a").hostname, "example.com");
});

test("addresses are sorted into public and private", () => {
  for (const address of ["172.20.0.1", "100.64.0.1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:7f00:1"]) assert.equal(isPrivateAddress(address), true, address);
  for (const address of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.equal(isPrivateAddress(address), false, address);
});

test("a public-looking name that resolves to this machine is refused at connect time", async () => {
  const dns = await import("node:dns");
  const original = dns.default.lookup;
  (dns.default as any).lookup = (_: string, options: any, callback: any) => callback(null, options.all ? [{ address: "127.0.0.1", family: 4 }] : "127.0.0.1", 4);
  try {
    await assert.rejects(safeFetch(`http://rebind.example.com:${port}/`, { accept: "*/*" }), (error: FetchProblem) => error.code === "blocked_host");
  } finally {
    (dns.default as any).lookup = original;
  }
});

test("only real pictures count as images", () => {
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImage(Buffer.from("RIFF....WEBPVP8 ")), "image/webp");
  assert.equal(sniffImage(Buffer.from("<svg onload=alert(1)>")), null);
});

test("older Korean pages are decoded by their own charset", () => {
  assert.equal(decodeHtml(Buffer.from([0xb0, 0xa1]), "text/html; charset=euc-kr"), "가");
});
