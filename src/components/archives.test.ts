import { describe, expect, it } from "vitest";
import { bucketSettings, byteSize, canSave, canTest, emptyBucket, isPlainHttp, passphraseProblem, testedWith, type BucketValues } from "./archives";

const filled = (more: Partial<BucketValues> = {}): BucketValues => ({
  ...emptyBucket(),
  endpoint: "https://s3.example.com",
  bucket: "koona-backups",
  keyId: "AKIAEXAMPLE",
  secret: "not-a-real-secret",
  ...more,
});

describe("the bucket form (NP-155)", () => {
  it("starts with the default prefix, path-style addressing and the region auto", () => {
    expect(emptyBucket()).toMatchObject({ prefix: "koona-pin/", pathStyle: true, region: "auto", plainHttpOk: false });
  });
  it("sends trimmed settings: https for an address without a scheme, a prefix ending in /, consent only for http", () => {
    expect(bucketSettings(filled({ endpoint: " s3.example.com/ ", prefix: "/backups", bucket: " b ", keyId: " k ", region: " " }))).toEqual({
      endpoint: "https://s3.example.com",
      region: "auto",
      bucket: "b",
      prefix: "backups/",
      path_style: true,
      key_id: "k",
      plain_http_ok: false,
    });
    expect(bucketSettings(filled({ prefix: "" })).prefix).toBe("");
    expect(bucketSettings(filled({ plainHttpOk: true })).plain_http_ok).toBe(false);
    expect(bucketSettings(filled({ endpoint: "http://192.168.1.20:9000", plainHttpOk: true })).plain_http_ok).toBe(true);
  });
  it("warns about plain http", () => {
    expect(isPlainHttp("http://nas.local:9000")).toBe(true);
    expect(isPlainHttp(" HTTP://nas.local")).toBe(true);
    expect(isPlainHttp("https://s3.example.com")).toBe(false);
  });
  it("tests only with every field the connection needs, and http agreed to", () => {
    expect(canTest(filled())).toBe(true);
    expect(canTest(filled({ secret: "" }))).toBe(false);
    expect(canTest(filled({ bucket: " " }))).toBe(false);
    expect(canTest(filled({ endpoint: "http://nas.local:9000" }))).toBe(false);
    expect(canTest(filled({ endpoint: "http://nas.local:9000", plainHttpOk: true }))).toBe(true);
  });
  it("asks a new passphrase twice and long enough, the existing key's once", () => {
    const base = { encrypt: true, keyExists: false, passphrase: "", again: "" };
    expect(passphraseProblem({ ...base, encrypt: false })).toBeNull();
    expect(passphraseProblem(base)).toBe("empty");
    expect(passphraseProblem({ ...base, passphrase: "short" })).toBe("short");
    expect(passphraseProblem({ ...base, passphrase: "long enough", again: "long enougg" })).toBe("mismatch");
    expect(passphraseProblem({ ...base, passphrase: "long enough", again: "long enough" })).toBeNull();
    expect(passphraseProblem({ ...base, keyExists: true, passphrase: "x" })).toBeNull();
  });
  it("saves only after a test passed with the values as they are now", () => {
    const values = filled();
    const pass = { encrypt: false, keyExists: false, passphrase: "", again: "" };
    expect(canSave(values, null, pass)).toBe(false);
    const tested = testedWith(values);
    expect(canSave(values, tested, pass)).toBe(true);
    expect(canSave({ ...values, secret: "another" }, tested, pass)).toBe(false);
    expect(canSave({ ...values, prefix: "other/" }, tested, pass)).toBe(false);
    // Spaces the settings drop don't ask for another test.
    expect(canSave({ ...values, bucket: " koona-backups " }, tested, pass)).toBe(true);
    expect(canSave(values, tested, { ...pass, encrypt: true })).toBe(false);
  });
  it("says sizes as people read them", () => {
    expect(byteSize(12_400_000, "en")).toBe("12.4 MB");
    expect(byteSize(840_000, "en")).toBe("840 kB");
    expect(byteSize(12, "en")).toBe("1 kB");
    expect(byteSize(2_300_000_000, "en")).toBe("2.3 GB");
  });
});
