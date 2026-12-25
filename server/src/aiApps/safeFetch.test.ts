import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublicAddress, safeFetch } from "./safeFetch.js";

test("only public addresses count as public", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:7f00:1::", "2001:db8::1", "nonsense", ""])
    assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "104.18.32.47", "2606:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("refuses addresses that lead inside, before connecting", async () => {
  for (const url of ["http://example.com/a.png", "https://127.0.0.1/a", "https://[::1]/a", "https://[::ffff:7f00:1]/a", "https://2130706433/a", "https://0x7f.1/a", "https://169.254.169.254/latest", "https://localhost/a", "https://user:pw@example.com/a", "https://example.com:8443/a", "file:///etc/passwd", "not an address"])
    await assert.rejects(safeFetch(url, { maxBytes: 10, timeoutMs: 5_000 }), (e: Error) => !/pw|passwd/.test(e.message), url);
});
